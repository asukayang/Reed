// Reed HarmonyOS native bridge (NAPI module "reed", built into libreed.so).
//
//   open(root, device)       -> "http://127.0.0.1:<port>/<32-hex-token>/" (throws on failure)
//   call(command, argsJson)  -> the raw JSON envelope returned by pr_call
//   foreground(active)       -> void lifecycle hint for the core's background loops
//
// The loopback server binds 127.0.0.1 on a system-chosen port and serves only GET/HEAD under a
// 128-bit random path prefix. Under that prefix, bundled engine files come from the generated
// `assets` map; every other path is forwarded to pr_resource (book entries, covers, TXT text,
// PDF byte ranges). There is no command route on the HTTP surface.
//
// WebDAV credentials go through the HarmonyOS Asset Store NDK (libasset_ndk.z.so): the Rust
// credential reference is the asset alias and the password is ASSET_TAG_SECRET.

#define _GNU_SOURCE 1

#include <napi/native_api.h>
#include <asset/asset_api.h>

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

#include "pure_reader.h"
#include "assets.h"

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

namespace {

constexpr size_t kMaxHeaderBytes = 32768;
constexpr size_t kMaxHeaderCount = 128;
constexpr int kWorkerCount = 8;
constexpr size_t kMaxQueuedConnections = 64;
constexpr size_t kMaxAliasBytes = 256;
constexpr size_t kMaxSecretBytes = 1024;

// ---------------------------------------------------------------- strings & JSON

bool ascii_iequals(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i) {
        unsigned char ca = static_cast<unsigned char>(a[i]);
        unsigned char cb = static_cast<unsigned char>(b[i]);
        if (ca >= 'A' && ca <= 'Z') ca = static_cast<unsigned char>(ca + ('a' - 'A'));
        if (cb >= 'A' && cb <= 'Z') cb = static_cast<unsigned char>(cb + ('a' - 'A'));
        if (ca != cb) return false;
    }
    return true;
}

bool has_extension_ci(std::string_view path, std::string_view ext) {
    if (path.size() <= ext.size() || path[path.size() - ext.size() - 1] != '.') return false;
    return ascii_iequals(path.substr(path.size() - ext.size()), ext);
}

void append_json_escaped(std::string& out, std::string_view in) {
    static const char kHex[] = "0123456789abcdef";
    for (unsigned char c : in) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    out += "\\u00";
                    out.push_back(kHex[c >> 4]);
                    out.push_back(kHex[c & 0x0f]);
                } else {
                    out.push_back(static_cast<char>(c));
                }
        }
    }
}

std::string json_quote(std::string_view value) {
    std::string out;
    out.reserve(value.size() + 2);
    out.push_back('"');
    append_json_escaped(out, value);
    out.push_back('"');
    return out;
}

void append_utf8(std::string& out, uint32_t cp) {
    if (cp <= 0x7f) {
        out.push_back(static_cast<char>(cp));
    } else if (cp <= 0x7ff) {
        out.push_back(static_cast<char>(0xc0 | (cp >> 6)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
    } else if (cp <= 0xffff) {
        out.push_back(static_cast<char>(0xe0 | (cp >> 12)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3f)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
    } else {
        out.push_back(static_cast<char>(0xf0 | (cp >> 18)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3f)));
        out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3f)));
        out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
    }
}

// Small read-only JSON reader: enough for the flat envelopes and header maps the core emits.
class JsonReader {
public:
    explicit JsonReader(std::string_view text) : s_(text) {}

    void ws() {
        while (i_ < s_.size()) {
            char c = s_[i_];
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                ++i_;
            } else {
                break;
            }
        }
    }

    bool consume(char c) {
        ws();
        if (i_ < s_.size() && s_[i_] == c) {
            ++i_;
            return true;
        }
        return false;
    }

    size_t pos() const { return i_; }
    void reset(size_t p) { i_ = p; }

    bool parse_bool(bool& out) {
        ws();
        if (s_.substr(i_, 4) == "true") {
            i_ += 4;
            out = true;
            return true;
        }
        if (s_.substr(i_, 5) == "false") {
            i_ += 5;
            out = false;
            return true;
        }
        return false;
    }

    bool parse_u64(uint64_t& out) {
        ws();
        if (i_ >= s_.size() || s_[i_] < '0' || s_[i_] > '9') return false;
        uint64_t value = 0;
        while (i_ < s_.size() && s_[i_] >= '0' && s_[i_] <= '9') {
            uint64_t digit = static_cast<uint64_t>(s_[i_] - '0');
            if (value > (std::numeric_limits<uint64_t>::max() - digit) / 10) {
                while (i_ < s_.size() && s_[i_] >= '0' && s_[i_] <= '9') ++i_;
                return false;
            }
            value = value * 10 + digit;
            ++i_;
        }
        out = value;
        return true;
    }

    bool parse_string(std::string& out) {
        ws();
        if (i_ >= s_.size() || s_[i_] != '"') return false;
        ++i_;
        out.clear();
        while (i_ < s_.size()) {
            unsigned char c = static_cast<unsigned char>(s_[i_++]);
            if (c == '"') return true;
            if (c < 0x20) return false;
            if (c != '\\') {
                out.push_back(static_cast<char>(c));
                continue;
            }
            if (i_ >= s_.size()) return false;
            char esc = s_[i_++];
            switch (esc) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    uint32_t cp = 0;
                    if (!parse_hex4(cp)) return false;
                    if (cp >= 0xd800 && cp <= 0xdbff) {
                        if (i_ + 2 > s_.size() || s_[i_] != '\\' || s_[i_ + 1] != 'u') return false;
                        i_ += 2;
                        uint32_t low = 0;
                        if (!parse_hex4(low) || low < 0xdc00 || low > 0xdfff) return false;
                        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
                    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
                        return false;
                    }
                    append_utf8(out, cp);
                    break;
                }
                default:
                    return false;
            }
        }
        return false;
    }

    bool skip_value() {
        ws();
        if (i_ >= s_.size()) return false;
        char c = s_[i_];
        if (c == '"') {
            std::string ignored;
            return parse_string(ignored);
        }
        if (c == '{') {
            ++i_;
            if (consume('}')) return true;
            for (;;) {
                std::string key;
                if (!parse_string(key) || !consume(':') || !skip_value()) return false;
                if (consume(',')) continue;
                return consume('}');
            }
        }
        if (c == '[') {
            ++i_;
            if (consume(']')) return true;
            for (;;) {
                if (!skip_value()) return false;
                if (consume(',')) continue;
                return consume(']');
            }
        }
        if (c == '-' || (c >= '0' && c <= '9')) {
            ++i_;
            while (i_ < s_.size()) {
                char n = s_[i_];
                if ((n >= '0' && n <= '9') || n == '+' || n == '-' || n == '.' || n == 'e' || n == 'E') {
                    ++i_;
                } else {
                    break;
                }
            }
            return true;
        }
        if (s_.substr(i_, 4) == "true") { i_ += 4; return true; }
        if (s_.substr(i_, 5) == "false") { i_ += 5; return true; }
        if (s_.substr(i_, 4) == "null") { i_ += 4; return true; }
        return false;
    }

private:
    bool parse_hex4(uint32_t& out) {
        if (i_ + 4 > s_.size()) return false;
        uint32_t v = 0;
        for (int k = 0; k < 4; ++k) {
            char c = s_[i_++];
            v <<= 4;
            if (c >= '0' && c <= '9') v |= static_cast<uint32_t>(c - '0');
            else if (c >= 'a' && c <= 'f') v |= static_cast<uint32_t>(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') v |= static_cast<uint32_t>(c - 'A' + 10);
            else return false;
        }
        out = v;
        return true;
    }

    std::string_view s_;
    size_t i_ = 0;
};

struct Envelope {
    bool has_ok = false;
    bool ok = false;
    bool has_u64 = false;
    uint64_t u64 = 0;
    std::string error;
};

bool parse_envelope(std::string_view text, Envelope& out) {
    JsonReader r(text);
    if (!r.consume('{')) return false;
    if (r.consume('}')) return out.has_ok;
    for (;;) {
        std::string key;
        if (!r.parse_string(key) || !r.consume(':')) return false;
        if (key == "ok") {
            bool value = false;
            if (!r.parse_bool(value)) return false;
            out.has_ok = true;
            out.ok = value;
        } else if (key == "error") {
            if (!r.parse_string(out.error)) return false;
        } else if (key == "value") {
            size_t mark = r.pos();
            uint64_t number = 0;
            if (r.parse_u64(number)) {
                out.has_u64 = true;
                out.u64 = number;
            } else {
                r.reset(mark);
                if (!r.skip_value()) return false;
            }
        } else if (!r.skip_value()) {
            return false;
        }
        if (r.consume(',')) continue;
        return r.consume('}') && out.has_ok;
    }
}

bool parse_flat_string_object(std::string_view text, std::vector<std::pair<std::string, std::string>>& out) {
    out.clear();
    JsonReader r(text);
    if (!r.consume('{')) return false;
    if (r.consume('}')) return true;
    for (;;) {
        std::string key;
        std::string value;
        if (!r.parse_string(key) || !r.consume(':') || !r.parse_string(value)) return false;
        out.emplace_back(std::move(key), std::move(value));
        if (r.consume(',')) continue;
        return r.consume('}');
    }
}

// ---------------------------------------------------------------- HarmonyOS Asset Store credentials

std::mutex g_secret_mutex;

Asset_Blob blob_of(const std::string& bytes) {
    Asset_Blob blob{};
    blob.size = static_cast<uint32_t>(bytes.size());
    blob.data = reinterpret_cast<uint8_t*>(const_cast<char*>(bytes.data()));
    return blob;
}

Asset_Attr attr_blob(Asset_Tag tag, Asset_Blob blob) {
    Asset_Attr attr{};
    attr.tag = tag;
    attr.value.blob = blob;
    return attr;
}

Asset_Attr attr_u32(Asset_Tag tag, uint32_t value) {
    Asset_Attr attr{};
    attr.tag = tag;
    attr.value.u32 = value;
    return attr;
}

std::string error_json(std::string_view message) {
    std::string out = "{\"ok\":false,\"error\":\"";
    append_json_escaped(out, message);
    out += "\"}";
    return out;
}

std::string asset_error_text(int32_t code) {
    const char* what = "HarmonyOS asset store error";
    switch (code) {
        case ASSET_PERMISSION_DENIED: what = "Permission to use the HarmonyOS asset store was denied"; break;
        case ASSET_INVALID_ARGUMENT: what = "The HarmonyOS asset store rejected the credential"; break;
        case ASSET_SERVICE_UNAVAILABLE: what = "The HarmonyOS asset store service is unavailable"; break;
        case ASSET_NOT_FOUND: what = "The password is not stored on this device"; break;
        case ASSET_DUPLICATED: what = "The credential already exists in the HarmonyOS asset store"; break;
        case ASSET_ACCESS_DENIED: what = "Access to the stored password was denied"; break;
        case ASSET_STATUS_MISMATCH: what = "Unlock the device once after restarting to access the stored password"; break;
        case ASSET_OUT_OF_MEMORY: what = "The HarmonyOS asset store ran out of memory"; break;
        case ASSET_DATA_CORRUPTED: what = "The stored password is corrupted"; break;
        case ASSET_DATABASE_ERROR: what = "The HarmonyOS asset store database failed"; break;
        case ASSET_CRYPTO_ERROR: what = "The HarmonyOS asset store could not encrypt or decrypt the password"; break;
        default: break;
    }
    return std::string(what) + " (code " + std::to_string(code) + ")";
}

std::string asset_failure_json(int32_t code) {
    return error_json(asset_error_text(code));
}

// get: the alias is the Rust credential reference; the plaintext lives in ASSET_TAG_SECRET.
std::string secret_get_json(const std::string& reference) {
    Asset_Blob alias = blob_of(reference);
    Asset_Attr query[2];
    query[0] = attr_blob(ASSET_TAG_ALIAS, alias);
    query[1] = attr_u32(ASSET_TAG_RETURN_TYPE, ASSET_RETURN_ALL);

    Asset_ResultSet results{};
    int32_t rc = OH_Asset_Query(query, 2, &results);
    if (rc != ASSET_SUCCESS) return asset_failure_json(rc);

    std::string secret;
    int32_t failure = ASSET_NOT_FOUND;
    if (results.count > 0 && results.results != nullptr) {
        Asset_Attr* attr = OH_Asset_ParseAttr(&results.results[0], ASSET_TAG_SECRET);
        if (attr != nullptr && attr->value.blob.data != nullptr) {
            secret.assign(reinterpret_cast<const char*>(attr->value.blob.data), attr->value.blob.size);
            failure = ASSET_SUCCESS;
        } else {
            failure = ASSET_DATA_CORRUPTED;
        }
    }
    OH_Asset_FreeResultSet(&results);
    if (failure != ASSET_SUCCESS) return asset_failure_json(failure);

    std::string out = "{\"ok\":true,\"value\":\"";
    append_json_escaped(out, secret);
    out += "\"}";
    return out;
}

// set: update the existing alias first, otherwise add it. Attributes chosen:
//   access after first unlock (background sync works without an unlocked screen), no user-auth
//   prompt (the Rust callback is synchronous and runs on worker threads), and local-only (never
//   synced or cloned). ASSET_TAG_IS_PERSISTENT is deliberately omitted: its default is false
//   (removed on uninstall), and passing the tag would require STORE_PERSISTENT_DATA.
std::string secret_set_json(const std::string& reference, const std::string& secret) {
    if (secret.empty()) return error_json("The WebDAV password is empty");
    if (secret.size() > kMaxSecretBytes) {
        return error_json("The WebDAV password is longer than 1024 bytes, which the HarmonyOS asset store cannot hold");
    }
    Asset_Blob alias = blob_of(reference);
    Asset_Blob secret_blob = blob_of(secret);

    Asset_Attr query[1];
    query[0] = attr_blob(ASSET_TAG_ALIAS, alias);
    Asset_Attr update[1];
    update[0] = attr_blob(ASSET_TAG_SECRET, secret_blob);

    int32_t rc = OH_Asset_Update(query, 1, update, 1);
    if (rc == ASSET_NOT_FOUND) {
        Asset_Attr attrs[6];
        attrs[0] = attr_blob(ASSET_TAG_ALIAS, alias);
        attrs[1] = attr_blob(ASSET_TAG_SECRET, secret_blob);
        attrs[2] = attr_u32(ASSET_TAG_ACCESSIBILITY, ASSET_ACCESSIBILITY_DEVICE_FIRST_UNLOCKED);
        attrs[3] = attr_u32(ASSET_TAG_AUTH_TYPE, ASSET_AUTH_TYPE_NONE);
        attrs[4] = attr_u32(ASSET_TAG_SYNC_TYPE, ASSET_SYNC_TYPE_NEVER);
        attrs[5] = attr_u32(ASSET_TAG_CONFLICT_RESOLUTION, ASSET_CONFLICT_OVERWRITE);
        rc = OH_Asset_Add(attrs, 6);
        if (rc == ASSET_DUPLICATED) rc = OH_Asset_Update(query, 1, update, 1);
    }
    if (rc != ASSET_SUCCESS) return asset_failure_json(rc);
    return "{\"ok\":true}";
}

// delete: the core treats a missing credential as already deleted (matches the desktop keyring).
std::string secret_delete_json(const std::string& reference) {
    Asset_Blob alias = blob_of(reference);
    Asset_Attr query[1];
    query[0] = attr_blob(ASSET_TAG_ALIAS, alias);
    int32_t rc = OH_Asset_Remove(query, 1);
    if (rc == ASSET_SUCCESS || rc == ASSET_NOT_FOUND) return "{\"ok\":true}";
    return asset_failure_json(rc);
}

std::string dispatch_secret(std::string_view operation, std::string_view reference, const char* value) {
    if (reference.empty()) return error_json("The credential reference is empty");
    if (reference.size() > kMaxAliasBytes) return error_json("The credential reference is longer than 256 bytes");
    std::string ref(reference);
    if (operation == "get") return secret_get_json(ref);
    if (operation == "set") {
        if (value == nullptr) return error_json("The WebDAV password is missing");
        return secret_set_json(ref, std::string(value));
    }
    if (operation == "delete") return secret_delete_json(ref);
    return error_json("Unsupported credential operation");
}

// Called synchronously by Rust worker threads. The returned string is allocated with malloc and
// released by the core with libc free. No exception may cross this extern "C" boundary.
extern "C" char* reed_secret_callback(void* /*ctx*/, const char* operation, const char* reference, const char* value_or_null) {
    std::string json;
    try {
        std::lock_guard<std::mutex> lock(g_secret_mutex);
        if (operation == nullptr || reference == nullptr) {
            json = error_json("Invalid credential request");
        } else {
            json = dispatch_secret(operation, reference, value_or_null);
        }
    } catch (...) {
        json = "{\"ok\":false,\"error\":\"HarmonyOS credential store failure\"}";
    }
    char* out = static_cast<char*>(std::malloc(json.size() + 1));
    if (out == nullptr) return nullptr;
    std::memcpy(out, json.data(), json.size());
    out[json.size()] = '\0';
    return out;
}

std::string take_owned(char* value) {
    std::string text = value != nullptr ? std::string(value) : std::string("null");
    if (value != nullptr) pr_string_free(value);
    return text;
}

// ---------------------------------------------------------------- HTTP helpers

bool is_token_char(unsigned char c) {
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return true;
    switch (c) {
        case '!': case '#': case '$': case '%': case '&': case '\'': case '*': case '+':
        case '-': case '.': case '^': case '_': case '`': case '|': case '~':
            return true;
        default:
            return false;
    }
}

bool valid_header_name(const std::string& name) {
    if (name.empty()) return false;
    for (unsigned char c : name) if (!is_token_char(c)) return false;
    return true;
}

bool valid_header_value(const std::string& value) {
    for (unsigned char c : value) {
        if ((c < 0x20 && c != '\t') || c == 0x7f) return false;
    }
    return true;
}

bool send_all(int fd, const char* data, size_t length) {
    while (length > 0) {
        ssize_t n = ::send(fd, data, length, MSG_NOSIGNAL);
        if (n > 0) {
            data += static_cast<size_t>(n);
            length -= static_cast<size_t>(n);
            continue;
        }
        if (n < 0 && errno == EINTR) continue;
        return false;
    }
    return true;
}

const char* reason_phrase(int status) {
    switch (status) {
        case 200: return "OK";
        case 204: return "No Content";
        case 206: return "Partial Content";
        case 304: return "Not Modified";
        case 400: return "Bad Request";
        case 403: return "Forbidden";
        case 404: return "Not Found";
        case 405: return "Method Not Allowed";
        case 413: return "Payload Too Large";
        case 416: return "Range Not Satisfiable";
        case 431: return "Request Header Fields Too Large";
        case 500: return "Internal Server Error";
        case 501: return "Not Implemented";
        case 503: return "Service Unavailable";
        default: return "Status";
    }
}

// Always answers with "Connection: close". HEAD gets the same headers (including Content-Length)
// as GET and no body. If the caller supplied no Content-Length, the entity length is used.
void write_http(int fd, int status, const std::vector<std::pair<std::string, std::string>>& headers,
                const char* body, size_t entity_length, bool is_head) {
    std::string out;
    out.reserve(256);
    out += "HTTP/1.1 ";
    out += std::to_string(status);
    out.push_back(' ');
    out += reason_phrase(status);
    out += "\r\n";
    bool has_length = false;
    for (const auto& header : headers) {
        if (ascii_iequals(header.first, "content-length")) has_length = true;
        if (ascii_iequals(header.first, "connection")) continue;
        out += header.first;
        out += ": ";
        out += header.second;
        out += "\r\n";
    }
    if (!has_length) {
        out += "Content-Length: ";
        out += std::to_string(entity_length);
        out += "\r\n";
    }
    out += "Connection: close\r\n\r\n";
    if (!send_all(fd, out.data(), out.size())) return;
    if (!is_head && body != nullptr && entity_length > 0) send_all(fd, body, entity_length);
}

void send_plain(int fd, int status, std::string_view message,
                const std::vector<std::pair<std::string, std::string>>& extra, bool is_head) {
    std::vector<std::pair<std::string, std::string>> headers;
    headers.emplace_back("Content-Type", "text/plain; charset=utf-8");
    headers.emplace_back("Cache-Control", "no-store");
    headers.emplace_back("X-Content-Type-Options", "nosniff");
    headers.emplace_back("Referrer-Policy", "no-referrer");
    for (const auto& header : extra) headers.push_back(header);
    write_http(fd, status, headers, message.data(), message.size(), is_head);
}

std::string page_csp(const std::string& origin) {
    // Same shape as the iOS engine page policy: engine scripts only from this origin, book data
    // only from this loopback origin, blob workers/frames for foliate and PDF.js.
    return "default-src 'self' blob: data:; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; "
           "connect-src 'self' " + origin + "; img-src 'self' blob: data:; font-src 'self' blob: data:; "
           "worker-src 'self' blob:; frame-src blob:; object-src 'none'; base-uri 'none'";
}

std::string book_csp(const std::string& origin) {
    // Book resources stay inert: no script, no nested frame, images/fonts only from blobs or here.
    return "default-src 'none'; script-src 'none'; style-src 'unsafe-inline' " + origin +
           "; img-src data: blob: " + origin + "; font-src data: blob: " + origin +
           "; object-src 'none'; base-uri 'none'; sandbox allow-same-origin";
}

std::string mime_for(std::string_view path) {
    if (has_extension_ci(path, "html") || has_extension_ci(path, "htm")) return "text/html; charset=utf-8";
    if (has_extension_ci(path, "js") || has_extension_ci(path, "mjs")) return "text/javascript; charset=utf-8";
    if (has_extension_ci(path, "css")) return "text/css; charset=utf-8";
    if (has_extension_ci(path, "json")) return "application/json; charset=utf-8";
    if (has_extension_ci(path, "svg")) return "image/svg+xml";
    if (has_extension_ci(path, "png")) return "image/png";
    if (has_extension_ci(path, "jpg") || has_extension_ci(path, "jpeg")) return "image/jpeg";
    if (has_extension_ci(path, "gif")) return "image/gif";
    if (has_extension_ci(path, "webp")) return "image/webp";
    if (has_extension_ci(path, "ico")) return "image/x-icon";
    if (has_extension_ci(path, "woff")) return "font/woff";
    if (has_extension_ci(path, "woff2")) return "font/woff2";
    if (has_extension_ci(path, "ttf")) return "font/ttf";
    if (has_extension_ci(path, "otf")) return "font/otf";
    if (has_extension_ci(path, "wasm")) return "application/wasm";
    if (has_extension_ci(path, "bcmap")) return "application/octet-stream";
    if (has_extension_ci(path, "pdf")) return "application/pdf";
    if (has_extension_ci(path, "txt")) return "text/plain; charset=utf-8";
    return "application/octet-stream";
}

enum class RangeParse { kIgnored, kValid, kUnsatisfiable };

// Single byte range for static assets. Multi-range or syntactically foreign units are ignored
// (serve 200); a well-formed but unsatisfiable range becomes 416. Book bytes, including PDF
// ranges and 413/416 policy, are decided entirely by the core's pr_resource.
RangeParse parse_static_range(std::string_view header, size_t size, size_t& start, size_t& end) {
    while (!header.empty() && (header.front() == ' ' || header.front() == '\t')) header.remove_prefix(1);
    while (!header.empty() && (header.back() == ' ' || header.back() == '\t')) header.remove_suffix(1);
    if (header.size() < 6 || !ascii_iequals(header.substr(0, 6), "bytes=")) return RangeParse::kIgnored;
    std::string_view spec = header.substr(6);
    if (spec.find(',') != std::string_view::npos) return RangeParse::kIgnored;
    size_t dash = spec.find('-');
    if (dash == std::string_view::npos) return RangeParse::kIgnored;
    std::string_view left = spec.substr(0, dash);
    std::string_view right = spec.substr(dash + 1);

    auto parse_decimal = [](std::string_view text, size_t& out) -> bool {
        if (text.empty()) return false;
        size_t value = 0;
        for (char c : text) {
            if (c < '0' || c > '9') return false;
            size_t digit = static_cast<size_t>(c - '0');
            if (value > (std::numeric_limits<size_t>::max() - digit) / 10) return false;
            value = value * 10 + digit;
        }
        out = value;
        return true;
    };

    if (left.empty()) {
        size_t suffix = 0;
        if (!parse_decimal(right, suffix)) return RangeParse::kIgnored;
        if (suffix == 0 || size == 0) return RangeParse::kUnsatisfiable;
        start = suffix >= size ? 0 : size - suffix;
        end = size - 1;
        return RangeParse::kValid;
    }
    size_t first = 0;
    if (!parse_decimal(left, first)) return RangeParse::kIgnored;
    if (right.empty()) {
        if (size == 0 || first >= size) return RangeParse::kUnsatisfiable;
        start = first;
        end = size - 1;
        return RangeParse::kValid;
    }
    size_t last = 0;
    if (!parse_decimal(right, last)) return RangeParse::kIgnored;
    if (first > last || first >= size) return RangeParse::kUnsatisfiable;
    start = first;
    end = std::min(last, size - 1);
    return RangeParse::kValid;
}

struct HttpRequest {
    std::string method;
    std::string target;
    std::string raw_path;
    std::string raw_query;
    bool has_query = false;
    std::map<std::string, std::string> headers;

    const std::string* header(const char* name) const {
        auto it = headers.find(name);
        return it == headers.end() ? nullptr : &it->second;
    }
};

// Reads until CRLFCRLF or the header limit / 5 s total deadline, whichever comes first.
bool read_request_head(int fd, std::string& head, bool& too_large) {
    too_large = false;
    head.clear();
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
    char buffer[4096];
    for (;;) {
        if (head.find("\r\n\r\n") != std::string::npos) {
            head.resize(head.find("\r\n\r\n"));
            return true;
        }
        if (head.size() >= kMaxHeaderBytes) {
            too_large = true;
            return false;
        }
        auto now = std::chrono::steady_clock::now();
        if (now >= deadline) return false;
        auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count();
        if (remaining < 1) remaining = 1;
        timeval tv{};
        tv.tv_sec = static_cast<time_t>(remaining / 1000);
        tv.tv_usec = static_cast<suseconds_t>((remaining % 1000) * 1000);
        ::setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
        size_t want = std::min(sizeof buffer, kMaxHeaderBytes - head.size());
        ssize_t n = ::recv(fd, buffer, want, 0);
        if (n > 0) {
            head.append(buffer, static_cast<size_t>(n));
            continue;
        }
        if (n < 0 && errno == EINTR) continue;
        return false;
    }
}

bool parse_request_head(std::string_view head, HttpRequest& out) {
    size_t first_end = head.find("\r\n");
    std::string_view request_line = first_end == std::string_view::npos ? head : head.substr(0, first_end);
    size_t sp1 = request_line.find(' ');
    if (sp1 == std::string_view::npos) return false;
    size_t sp2 = request_line.find(' ', sp1 + 1);
    if (sp2 == std::string_view::npos) return false;
    std::string_view method = request_line.substr(0, sp1);
    std::string_view target = request_line.substr(sp1 + 1, sp2 - sp1 - 1);
    std::string_view version = request_line.substr(sp2 + 1);
    if (method.empty() || target.empty() || target.front() != '/') return false;
    if (version.size() != 8 || version.substr(0, 7) != "HTTP/1." || (version[7] != '0' && version[7] != '1')) return false;
    for (unsigned char c : method) if (!is_token_char(c)) return false;
    for (unsigned char c : target) if (c < 0x21 || c == 0x7f) return false;

    out.method.assign(method);
    out.target.assign(target);
    size_t q = target.find('?');
    if (q == std::string_view::npos) {
        out.raw_path.assign(target);
        out.has_query = false;
    } else {
        out.raw_path.assign(target.substr(0, q));
        out.raw_query.assign(target.substr(q + 1));
        out.has_query = true;
    }

    size_t pos = first_end == std::string_view::npos ? head.size() : first_end + 2;
    size_t count = 0;
    while (pos < head.size()) {
        size_t next = head.find("\r\n", pos);
        std::string_view line = next == std::string_view::npos ? head.substr(pos) : head.substr(pos, next - pos);
        pos = next == std::string_view::npos ? head.size() : next + 2;
        if (line.empty()) continue;
        size_t colon = line.find(':');
        if (colon == std::string_view::npos || colon == 0) return false;
        std::string_view name = line.substr(0, colon);
        std::string_view value = line.substr(colon + 1);
        while (!value.empty() && (value.front() == ' ' || value.front() == '\t')) value.remove_prefix(1);
        while (!value.empty() && (value.back() == ' ' || value.back() == '\t')) value.remove_suffix(1);
        if (++count > kMaxHeaderCount) return false;

        std::string lower_name;
        lower_name.reserve(name.size());
        for (unsigned char c : name) {
            if (!is_token_char(c)) return false;
            if (c >= 'A' && c <= 'Z') c = static_cast<unsigned char>(c + ('a' - 'A'));
            lower_name.push_back(static_cast<char>(c));
        }
        for (unsigned char c : value) {
            if ((c < 0x20 && c != '\t') || c == 0x7f) return false;
        }
        out.headers[lower_name] = std::string(value);
    }
    return true;
}

bool is_managed_response_header(const std::string& name) {
    return ascii_iequals(name, "connection") || ascii_iequals(name, "keep-alive") ||
           ascii_iequals(name, "transfer-encoding") || ascii_iequals(name, "upgrade") ||
           ascii_iequals(name, "proxy-connection") || ascii_iequals(name, "te") ||
           ascii_iequals(name, "trailer") || ascii_iequals(name, "content-security-policy") ||
           ascii_iequals(name, "access-control-allow-origin") ||
           ascii_iequals(name, "access-control-expose-headers") ||
           ascii_iequals(name, "vary") || ascii_iequals(name, "x-content-type-options") ||
           ascii_iequals(name, "referrer-policy");
}

bool fill_random(uint8_t* out, size_t length) {
    int fd = -1;
    do {
        fd = ::open("/dev/urandom", O_RDONLY);
    } while (fd < 0 && errno == EINTR);
    if (fd < 0) return false;
    size_t done = 0;
    while (done < length) {
        ssize_t n = ::read(fd, out + done, length - done);
        if (n > 0) {
            done += static_cast<size_t>(n);
            continue;
        }
        if (n < 0 && errno == EINTR) continue;
        break;
    }
    ::close(fd);
    return done == length;
}

// ---------------------------------------------------------------- loopback resource server

class HttpServer {
public:
    static std::unique_ptr<HttpServer> create(pr_handle_t handle, std::string& error);

    ~HttpServer() { stop(); }

    const std::string& origin() const { return origin_; }
    const std::string& prefix() const { return prefix_; }
    const std::string& url() const { return url_; }

    bool start();
    void stop();

private:
    HttpServer(pr_handle_t handle, int listen_fd, std::string origin, std::string prefix)
        : handle_(handle), listen_fd_(listen_fd), origin_(std::move(origin)), prefix_(std::move(prefix)) {
        url_ = origin_ + prefix_;
    }

    void accept_loop();
    void worker_loop();
    bool enqueue(int fd);
    void serve_connection(int fd);
    void serve_asset(int fd, const HttpRequest& req, const std::string& key, std::string_view body, bool is_head);
    void serve_book(int fd, const HttpRequest& req, const std::string& rest, bool is_head);

    pr_handle_t handle_ = 0;
    std::atomic<int> listen_fd_{-1};
    std::string origin_;
    std::string prefix_;
    std::string url_;
    std::atomic<bool> running_{false};
    std::mutex queue_mutex_;
    std::condition_variable queue_cv_;
    std::deque<int> queue_;
    std::vector<std::thread> workers_;
    std::thread acceptor_;
};

std::unique_ptr<HttpServer> HttpServer::create(pr_handle_t handle, std::string& error) {
    int fd = ::socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) {
        error = std::string("socket() failed: ") + std::strerror(errno);
        return nullptr;
    }
    int flags = ::fcntl(fd, F_GETFD, 0);
    if (flags >= 0) ::fcntl(fd, F_SETFD, flags | FD_CLOEXEC);

    try {
        int one = 1;
        ::setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        address.sin_port = 0;
        if (::bind(fd, reinterpret_cast<sockaddr*>(&address), sizeof address) != 0) {
            error = std::string("bind(127.0.0.1:0) failed: ") + std::strerror(errno);
            ::close(fd);
            return nullptr;
        }
        if (::listen(fd, 128) != 0) {
            error = std::string("listen() failed: ") + std::strerror(errno);
            ::close(fd);
            return nullptr;
        }
        socklen_t socklen = sizeof address;
        if (::getsockname(fd, reinterpret_cast<sockaddr*>(&address), &socklen) != 0 || address.sin_family != AF_INET) {
            error = "getsockname() failed for the loopback server";
            ::close(fd);
            return nullptr;
        }
        uint16_t port = ntohs(address.sin_port);
        if (port == 0) {
            error = "The loopback server received no port";
            ::close(fd);
            return nullptr;
        }

        uint8_t random_bytes[16];
        if (!fill_random(random_bytes, sizeof random_bytes)) {
            error = "Cannot read randomness for the session token";
            ::close(fd);
            return nullptr;
        }
        static const char kHex[] = "0123456789abcdef";
        std::string token;
        token.reserve(32);
        for (uint8_t byte : random_bytes) {
            token.push_back(kHex[byte >> 4]);
            token.push_back(kHex[byte & 0x0f]);
        }
        std::string origin = "http://127.0.0.1:" + std::to_string(port);
        std::string prefix = "/" + token + "/";
        return std::unique_ptr<HttpServer>(new HttpServer(handle, fd, std::move(origin), std::move(prefix)));
    } catch (...) {
        ::close(fd);
        throw;
    }
}

bool HttpServer::start() {
    running_.store(true);
    try {
        workers_.reserve(kWorkerCount);
        for (int i = 0; i < kWorkerCount; ++i) workers_.emplace_back(&HttpServer::worker_loop, this);
        acceptor_ = std::thread(&HttpServer::accept_loop, this);
    } catch (...) {
        stop();
        return false;
    }
    return true;
}

void HttpServer::stop() {
    running_.store(false);
    const int fd = listen_fd_.load();
    // Wake the acceptor, but close its descriptor only after it has stopped polling/accepting:
    // closing a descriptor another thread is still using can hand its number to an unrelated fd.
    if (fd >= 0) ::shutdown(fd, SHUT_RDWR);
    {
        std::lock_guard<std::mutex> lock(queue_mutex_);
        for (int queued : queue_) ::close(queued);
        queue_.clear();
    }
    queue_cv_.notify_all();
    if (acceptor_.joinable()) acceptor_.join();
    const int closed = listen_fd_.exchange(-1);
    if (closed >= 0) ::close(closed);
    for (auto& worker : workers_) {
        if (worker.joinable()) worker.join();
    }
    workers_.clear();
}

bool HttpServer::enqueue(int fd) {
    std::unique_lock<std::mutex> lock(queue_mutex_);
    queue_cv_.wait_for(lock, std::chrono::milliseconds(200), [this] {
        return !running_.load() || queue_.size() < kMaxQueuedConnections;
    });
    if (!running_.load() || queue_.size() >= kMaxQueuedConnections) return false;
    queue_.push_back(fd);
    queue_cv_.notify_all();
    return true;
}

void HttpServer::accept_loop() {
    while (running_.load()) {
        int listen_fd = listen_fd_.load();
        if (listen_fd < 0) break;
        pollfd pfd{};
        pfd.fd = listen_fd;
        pfd.events = POLLIN;
        int ready = ::poll(&pfd, 1, 200);
        if (ready < 0) {
            if (errno == EINTR) continue;
            if (!running_.load()) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
            continue;
        }
        if (ready == 0) continue;
        if ((pfd.revents & POLLIN) == 0) {
            if (!running_.load()) break;
            if ((pfd.revents & (POLLERR | POLLHUP | POLLNVAL)) != 0) break;
            continue;
        }
        int fd = ::accept(listen_fd, nullptr, nullptr);
        if (fd < 0) {
            if (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK || errno == ECONNABORTED) continue;
            if (!running_.load()) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
            continue;
        }
        if (!running_.load()) {
            ::close(fd);
            break;
        }
        if (!enqueue(fd)) ::close(fd);
    }
}

void HttpServer::worker_loop() {
    for (;;) {
        int fd = -1;
        {
            std::unique_lock<std::mutex> lock(queue_mutex_);
            queue_cv_.wait(lock, [this] { return !running_.load() || !queue_.empty(); });
            if (!running_.load()) break;
            if (queue_.empty()) continue;
            fd = queue_.front();
            queue_.pop_front();
        }
        queue_cv_.notify_all();
        try {
            serve_connection(fd);
        } catch (...) {
            // A failed connection must never take the worker down.
        }
        ::close(fd);
    }
}

void HttpServer::serve_asset(int fd, const HttpRequest& req, const std::string& key, std::string_view body, bool is_head) {
    const size_t full = body.size();
    std::vector<std::pair<std::string, std::string>> headers;
    headers.emplace_back("Content-Type", mime_for(key));
    headers.emplace_back("Cache-Control", "no-cache");
    headers.emplace_back("Accept-Ranges", "bytes");
    headers.emplace_back("X-Content-Type-Options", "nosniff");
    headers.emplace_back("Referrer-Policy", "no-referrer");
    if (has_extension_ci(key, "html") || has_extension_ci(key, "htm")) {
        headers.emplace_back("Content-Security-Policy", page_csp(origin_));
    }

    size_t start = 0;
    size_t end = 0;
    RangeParse range = RangeParse::kIgnored;
    if (const std::string* range_header = req.header("range")) {
        range = parse_static_range(*range_header, full, start, end);
    }
    if (range == RangeParse::kUnsatisfiable) {
        std::vector<std::pair<std::string, std::string>> headers_416;
        headers_416.emplace_back("Content-Type", "text/plain; charset=utf-8");
        headers_416.emplace_back("Cache-Control", "no-store");
        headers_416.emplace_back("Content-Range", "bytes */" + std::to_string(full));
        headers_416.emplace_back("X-Content-Type-Options", "nosniff");
        static constexpr char kUnsatisfiable[] = "Range Not Satisfiable";
        write_http(fd, 416, headers_416, kUnsatisfiable, sizeof kUnsatisfiable - 1, is_head);
        return;
    }
    if (range == RangeParse::kValid) {
        const size_t length = end - start + 1;
        headers.emplace_back("Content-Range", "bytes " + std::to_string(start) + "-" + std::to_string(end) + "/" + std::to_string(full));
        write_http(fd, 206, headers, body.data() + start, length, is_head);
        return;
    }
    write_http(fd, 200, headers, body.data(), full, is_head);
}

void HttpServer::serve_book(int fd, const HttpRequest& req, const std::string& rest, bool is_head) {
    std::string ask;
    ask.reserve(rest.size() + req.raw_query.size() + 112);
    ask += "{\"method\":";
    ask += json_quote(req.method);
    ask += ",\"path\":";
    ask += json_quote("/" + rest);
    ask += ",\"query\":";
    if (req.has_query) ask += json_quote(req.raw_query); else ask += "null";
    ask += ",\"range\":";
    if (const std::string* range = req.header("range")) ask += json_quote(*range); else ask += "null";
    ask += ",\"origin\":";
    ask += json_quote(origin_);
    ask += "}";

    PrResource* raw = pr_resource(handle_, ask.c_str());
    if (raw == nullptr) {
        send_plain(fd, 500, "Book resource is unavailable", {}, is_head);
        return;
    }
    struct Release {
        PrResource* value;
        ~Release() {
            if (value != nullptr) pr_resource_free(value);
        }
    } release{raw};

    int status = raw->status;
    if (status < 100 || status > 599) status = 500;

    std::vector<std::pair<std::string, std::string>> headers;
    if (raw->headers_json != nullptr) {
        std::vector<std::pair<std::string, std::string>> parsed;
        if (parse_flat_string_object(raw->headers_json, parsed)) {
            for (auto& header : parsed) {
                if (is_managed_response_header(header.first)) continue;
                if (!valid_header_name(header.first) || !valid_header_value(header.second)) continue;
                headers.push_back(std::move(header));
            }
        }
    }
    bool has_type = false;
    for (const auto& header : headers) {
        if (ascii_iequals(header.first, "content-type")) {
            has_type = true;
            break;
        }
    }
    if (!has_type) headers.emplace_back("Content-Type", "application/octet-stream");
    headers.emplace_back("Content-Security-Policy", book_csp(origin_));
    headers.emplace_back("Access-Control-Allow-Origin", origin_);
    headers.emplace_back("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length");
    headers.emplace_back("Vary", "Origin");
    headers.emplace_back("X-Content-Type-Options", "nosniff");
    headers.emplace_back("Referrer-Policy", "no-referrer");

    const char* body = raw->data != nullptr ? reinterpret_cast<const char*>(raw->data) : nullptr;
    const size_t length = raw->data != nullptr ? raw->length : 0;
    write_http(fd, status, headers, body, length, is_head);
}

void HttpServer::serve_connection(int fd) {
    timeval send_timeout{};
    send_timeout.tv_sec = 30;
    ::setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &send_timeout, sizeof send_timeout);
    int one = 1;
    ::setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);

    std::string head;
    bool too_large = false;
    if (!read_request_head(fd, head, too_large)) {
        if (too_large) {
            send_plain(fd, 431, "Request header fields too large", {}, false);
        }
        return;
    }

    HttpRequest req;
    if (!parse_request_head(head, req)) {
        send_plain(fd, 400, "Bad Request", {}, false);
        return;
    }
    const bool is_head = req.method == "HEAD";
    if (req.method != "GET" && !is_head) {
        send_plain(fd, 405, "Method Not Allowed", {{"Allow", "GET, HEAD"}}, is_head);
        return;
    }

    const std::string host = origin_.substr(7);  // strip "http://"
    const std::string* host_header = req.header("host");
    if (host_header == nullptr || !ascii_iequals(*host_header, host)) {
        send_plain(fd, 403, "Forbidden", {}, is_head);
        return;
    }
    if (const std::string* req_origin = req.header("origin")) {
        if (!ascii_iequals(*req_origin, origin_)) {
            send_plain(fd, 403, "Origin not allowed", {}, is_head);
            return;
        }
    }
    if (req.raw_path.size() < prefix_.size() || req.raw_path.compare(0, prefix_.size(), prefix_) != 0) {
        send_plain(fd, 404, "Not Found", {}, is_head);
        return;
    }

    const std::string rest = req.raw_path.substr(prefix_.size());
    if (rest.empty()) {
        // Browsing the returned root URL directly opens the reader page.
        auto it = assets.find("/reader/index.html");
        if (it == assets.end()) it = assets.find("/index.html");
        if (it == assets.end()) {
            send_plain(fd, 404, "Not Found", {}, is_head);
            return;
        }
        serve_asset(fd, req, it->first, it->second, is_head);
        return;
    }
    const std::string key = "/" + rest;
    auto asset = assets.find(key);
    if (asset != assets.end()) {
        serve_asset(fd, req, key, asset->second, is_head);
        return;
    }
    serve_book(fd, req, rest, is_head);
}

// ---------------------------------------------------------------- NAPI module "reed"

std::mutex g_open_mutex;
pr_handle_t g_handle = 0;
HttpServer* g_server = nullptr;
std::string g_url;
bool g_foreground = true;

napi_value throw_error(napi_env env, const std::string& message) {
    napi_throw_error(env, nullptr, message.c_str());
    return nullptr;
}

napi_value throw_type_error(napi_env env, const std::string& message) {
    napi_throw_type_error(env, nullptr, message.c_str());
    return nullptr;
}

bool get_js_string(napi_env env, napi_value value, std::string& out) {
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_string) return false;
    size_t length = 0;
    if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) return false;
    std::vector<char> buffer(length + 1);
    size_t copied = 0;
    if (napi_get_value_string_utf8(env, value, buffer.data(), buffer.size(), &copied) != napi_ok) return false;
    out.assign(buffer.data(), copied);
    return true;
}

napi_value make_js_string(napi_env env, const std::string& text) {
    napi_value result = nullptr;
    if (napi_create_string_utf8(env, text.data(), text.size(), &result) != napi_ok) return nullptr;
    return result;
}

napi_value open_impl(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok || argc < 2) {
        return throw_type_error(env, "Reed open(root, device) expects two strings");
    }
    std::string root;
    std::string device;
    if (!get_js_string(env, argv[0], root) || !get_js_string(env, argv[1], device)) {
        return throw_type_error(env, "Reed open(root, device) expects two strings");
    }
    if (root.empty()) return throw_error(env, "Reed open: the root directory is empty");
    if (root.find('\0') != std::string::npos) return throw_error(env, "Reed open: the root directory contains a NUL byte");
    if (device.find('\0') != std::string::npos) return throw_error(env, "Reed open: the device name contains a NUL byte");

    std::lock_guard<std::mutex> open_lock(g_open_mutex);
    if (g_server != nullptr) {
        napi_value existing = make_js_string(env, g_url);
        if (existing == nullptr) return throw_error(env, "Reed open: cannot allocate the root URL");
        return existing;
    }
    g_handle = 0;
    g_url.clear();

    pr_handle_t handle = 0;
    std::unique_ptr<HttpServer> server;
    try {
        const std::string opened_raw = take_owned(pr_open(root.c_str(), device.c_str(), nullptr, &reed_secret_callback, nullptr));
        Envelope opened;
        if (!parse_envelope(opened_raw, opened) || !opened.ok) {
            throw std::runtime_error("pr_open failed: " + (!opened.error.empty() ? opened.error : opened_raw));
        }
        if (!opened.has_u64 || opened.u64 == 0) throw std::runtime_error("pr_open returned no handle");
        handle = static_cast<pr_handle_t>(opened.u64);

        std::string server_error;
        server = HttpServer::create(handle, server_error);
        if (server == nullptr) throw std::runtime_error(server_error);

        const std::string foreground_raw = take_owned(pr_set_foreground(handle, g_foreground ? 1 : 0));
        Envelope foreground_result;
        if (!parse_envelope(foreground_raw, foreground_result) || !foreground_result.ok) {
            throw std::runtime_error("cannot set the foreground state: " +
                                     (!foreground_result.error.empty() ? foreground_result.error : foreground_raw));
        }

        // Same value the Rust Store stores: origin plus the session prefix, without a trailing
        // slash. Store::resource_base_url then yields .../<token>/<bookId>/.
        std::string base = server->origin() + server->prefix();
        while (!base.empty() && base.back() == '/') base.pop_back();
        const std::string configure_args = "{\"baseUrl\":" + json_quote(base) + "}";
        const std::string configured_raw = take_owned(pr_call(handle, "set_resource_base", configure_args.c_str()));
        Envelope configured;
        if (!parse_envelope(configured_raw, configured) || !configured.ok) {
            throw std::runtime_error("cannot configure the resource base: " +
                                     (!configured.error.empty() ? configured.error : configured_raw));
        }
        if (!server->start()) throw std::runtime_error("cannot start the loopback resource server");

        napi_value result = make_js_string(env, server->url());
        if (result == nullptr) throw std::runtime_error("cannot allocate the root URL");
        g_url = server->url();
        g_handle = handle;
        g_server = server.release();
        return result;
    } catch (const std::exception& error) {
        g_handle = 0;
        g_url.clear();
        try {
            if (server != nullptr) server->stop();
            if (handle != 0) pr_close(handle);
        } catch (...) {
        }
        return throw_error(env, std::string("Reed open failed: ") + error.what());
    } catch (...) {
        g_handle = 0;
        g_url.clear();
        try {
            if (server != nullptr) server->stop();
            if (handle != 0) pr_close(handle);
        } catch (...) {
        }
        return throw_error(env, "Reed open failed: unknown native error");
    }
}

napi_value call_impl(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2] = {nullptr, nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok || argc < 2) {
        return throw_type_error(env, "Reed call(command, argsJson) expects two strings");
    }
    std::string command;
    std::string args;
    if (!get_js_string(env, argv[0], command) || !get_js_string(env, argv[1], args)) {
        return throw_type_error(env, "Reed call(command, argsJson) expects two strings");
    }
    if (command.find('\0') != std::string::npos || args.find('\0') != std::string::npos) {
        return throw_error(env, "Reed call: an argument contains a NUL byte");
    }
    if (command == "set_resource_base") {
        return throw_error(env, "set_resource_base is managed by the native host");
    }

    pr_handle_t handle = 0;
    {
        std::lock_guard<std::mutex> lock(g_open_mutex);
        handle = g_handle;
    }
    if (handle == 0) return throw_error(env, "Reed is not open; call open(root, device) first");

    try {
        const std::string raw = take_owned(pr_call(handle, command.c_str(), args.c_str()));
        napi_value result = make_js_string(env, raw);
        if (result == nullptr) return throw_error(env, "Reed call: cannot allocate the result string");
        return result;
    } catch (const std::exception& error) {
        return throw_error(env, std::string("Reed call failed: ") + error.what());
    } catch (...) {
        return throw_error(env, "Reed call failed: unknown native error");
    }
}

napi_value foreground_impl(napi_env env, napi_callback_info info) {
    napi_value undefined = nullptr;
    napi_get_undefined(env, &undefined);
    size_t argc = 1;
    napi_value argv[1] = {nullptr};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok || argc < 1) {
        return throw_type_error(env, "Reed foreground(active) expects a boolean");
    }
    napi_valuetype type = napi_undefined;
    if (napi_typeof(env, argv[0], &type) != napi_ok || type != napi_boolean) {
        return throw_type_error(env, "Reed foreground(active) expects a boolean");
    }
    bool active = false;
    if (napi_get_value_bool(env, argv[0], &active) != napi_ok) {
        return throw_type_error(env, "Reed foreground(active) expects a boolean");
    }
    pr_handle_t handle = 0;
    {
        std::lock_guard<std::mutex> lock(g_open_mutex);
        g_foreground = active;
        handle = g_handle;
    }
    if (handle != 0) {
        try {
            const std::string ignored = take_owned(pr_set_foreground(handle, active ? 1 : 0));
            (void)ignored;
        } catch (...) {
        }
    }
    return undefined;
}

napi_value open_entry(napi_env env, napi_callback_info info) {
    try {
        return open_impl(env, info);
    } catch (const std::exception& error) {
        return throw_error(env, std::string("Reed open failed: ") + error.what());
    } catch (...) {
        return throw_error(env, "Reed open failed: unknown native error");
    }
}

napi_value call_entry(napi_env env, napi_callback_info info) {
    try {
        return call_impl(env, info);
    } catch (const std::exception& error) {
        return throw_error(env, std::string("Reed call failed: ") + error.what());
    } catch (...) {
        return throw_error(env, "Reed call failed: unknown native error");
    }
}

napi_value foreground_entry(napi_env env, napi_callback_info info) {
    try {
        return foreground_impl(env, info);
    } catch (const std::exception& error) {
        return throw_error(env, std::string("Reed foreground failed: ") + error.what());
    } catch (...) {
        return throw_error(env, "Reed foreground failed: unknown native error");
    }
}

napi_value init(napi_env env, napi_value exports) {
    napi_property_descriptor methods[3] = {
        {"open", nullptr, open_entry, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"call", nullptr, call_entry, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"foreground", nullptr, foreground_entry, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    napi_define_properties(env, exports, 3, methods);
    return exports;
}

napi_module reed_module = {
    1, 0, nullptr, init, "reed", nullptr, {0},
};

extern "C" __attribute__((constructor)) void register_reed_module() {
    napi_module_register(&reed_module);
}

}  // namespace

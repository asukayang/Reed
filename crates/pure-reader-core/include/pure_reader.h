/* pure_reader.h — C ABI of the pure-reader-core static library.
 *
 * This header is the single source of truth for the native (iOS) bridge. The library reuses the
 * desktop Rust domain core (library, SQLite, hashing, archives, TXT, WebDAV, transfer, sync merge)
 * without any Tauri runtime dependency. Events are delivered through PrEventCallback; credentials
 * are supplied by PrSecretCallback (the host's Keychain). The host owns `ctx`; the library never
 * dereferences or frees it, and it stops calling the callbacks before `pr_close` returns.
 *
 * All functions are thread-safe. `pr_open` and `pr_call` are blocking and must not be called on the
 * UI thread; `pr_resource` may run concurrently with `pr_call` (see notes at the bottom).
 */
#ifndef PURE_READER_H
#define PURE_READER_H

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Opaque instance handle returned by pr_open. 0 is never a valid handle. */
typedef uint64_t pr_handle_t;

/* Event callback, invoked from Rust worker threads.
 *   event_name  borrowed UTF-8, valid only for the duration of the call (copy it if kept).
 *   ctx         the opaque pointer passed to pr_open.
 * The payload is intentionally empty: on receiving an event the host re-reads the relevant
 * persistent state through pr_call (matching the desktop "reader:*-changed" semantics). */
typedef void (*PrEventCallback)(void *ctx, const char *event_name);

/* Secret callback (Keychain bridge).
 *   operation     "get" | "set" | "delete"
 *   reference     opaque stable credential reference (currently "pure-reader:webdav:<sourceId>").
 *                 Map it 1:1 to a Keychain item, e.g. service "PureReader", account = reference.
 *   value_or_null the secret for "set"; NULL for "get"/"delete".
 * Returns a malloc/strdup allocated C string (the library clones it and frees it with libc free):
 *   get    -> {"ok":true,"value":"<password>"}   or {"ok":false,"error":"..."}
 *   set/del -> {"ok":true}                        or {"ok":false,"error":"..."}
 * For "get", value must be a JSON string; a missing secret is reported as an error envelope. */
typedef char *(*PrSecretCallback)(void *ctx, const char *operation, const char *reference, const char *value_or_null);

/* Binary resource response; release with pr_resource_free.
 *   status       HTTP-like status (200, 206, 404, 405, 413, 416, 500). Never 0.
 *   headers_json malloc'd flat JSON object of response headers ("Content-Type", "Content-Range",
 *                "Content-Length", "Accept-Ranges", "Cache-Control", ...), or NULL.
 *   data         malloc'd body (may be NULL when length == 0). */
typedef struct PrResource {
    int32_t  status;
    char    *headers_json;
    uint8_t *data;
    size_t   length;
} PrResource;

/* Open (or reopen) the library rooted at `root` (absolute, resolved by the host every launch —
 * never persisted). `device_name` is the display name shown on other devices. Returns a malloc'd
 * JSON envelope:
 *   {"ok":true,"value":<u64 handle>}  or  {"ok":false,"error":"..."}
 * The returned string is released with pr_string_free. Background sync/refresh loops start in the
 * foreground state. */
char *pr_open(const char *root, const char *device_name, PrEventCallback event_cb, PrSecretCallback secret_cb, void *ctx);

/* Run one business command. `command` is a Tauri command name (see COMMANDS below); `args_json`
 * is the camelCase argument object (e.g. {"bookId":"..."}). Returns the same envelope;
 * `value` is the command's JSON result (object/array/string/number/null). Malformed `args_json`
 * is reported as an error envelope, never silently treated as a null-arg success. */
char *pr_call(pr_handle_t handle, const char *command, const char *args_json);

/* Mobile lifecycle hint. `foreground=true` lets the background ticks run (and wakes them);
 * `false` parks them (persistent outbox/retry state stays in SQLite). Returns an envelope. */
char *pr_set_foreground(pr_handle_t handle, int foreground);

/* Close and drop the instance. Blocks new callbacks, waits for any in-flight callback to return,
 * then drops the instance. After this returns no event/secret callback will fire and the host may
 * free `ctx`. Do NOT call pr_close from inside a callback (it would deadlock waiting for itself). */
void pr_close(pr_handle_t handle);

/* Release a string returned by pr_open / pr_call / pr_set_foreground. NULL is a no-op. */
void pr_string_free(char *s);

/* Serve a book resource. `request_json`:
 *   {"method":"GET"|"HEAD", "path":"/<bookId>/<percent-encoded entry>",
 *    "query":"width=1600"|null, "range":"bytes=0-65535"|null, "origin":"http://127.0.0.1:<port>"}
 * `path`/`query`/`range` are the same shape the desktop reader URL produces; PDF Range, 416 and
 * 413 are handled by the core. The returned PrResource must be released with pr_resource_free. */
PrResource *pr_resource(pr_handle_t handle, const char *request_json);

/* Release a PrResource (including headers_json and data). NULL is a no-op. */
void pr_resource_free(PrResource *resource);

/* pr_call commands (Tauri command names, camelCase args). No Windows updater / window commands.
 *   list_books                     -> [ShelfBook]
 *   get_book {bookId}
 *   import_paths {paths:[...]}     -> {imported:[...], errors:[...]}
 *   remove_book {bookId}
 *   get_reader_manifest {bookId, encodingOverride?}
 *   remap_txt {bookId, locator, encoding} -> UTF-16 offset at original byte position
 *   save_progress {bookId, locator, percentage}
 *   get_bookmarks {bookId}
 *   toggle_bookmark {bookId, locator, excerpt?}
 *   get_settings
 *   save_settings {settings}
 *   update_book_metadata {bookId, title?, author?}
 *   set_book_cover {bookId, entryName}
 *   list_dav_sources
 *   save_dav_source {source}
 *   remove_dav_source {sourceId}
 *   test_dav_source {sourceId}
 *   browse_dav {sourceId, path}
 *   start_download {sourceId, path, isDirectory}
 *   list_downloads
 *   cancel_download {taskId}
 *   retry_download {taskId}
 *   get_book_cache {bookId}
 *   clear_book_cache {bookId}
 *   ensure_book {bookId}
 *   set_active_book {bookId?}
 *   get_sync_status
 *   set_sync_target {target?}
 *   sync_now
 *   get_sync_candidates {bookId}
 *   refresh_book_sync {bookId}
 *   accept_sync_candidate {bookId, deviceId, sequence}
 *   ignore_sync_candidate {bookId, deviceId, sequence}
 *   confirm_sync_candidate {bookId, deviceId, sequence}
 *   complete_sync_candidate {bookId, deviceId, sequence, locator, percentage, observed?, automatic?}
 *   get_library_status
 *   set_library_enabled {enabled}
 *   sync_library
 *   remove_library_book {bookId}
 *   set_resource_base {baseUrl}    (rewrites manifest/cover resource origin to the loopback endpoint)
 *
 * Events: "reader:library-changed", "reader:downloads-changed", "reader:sync-changed",
 *         "reader:bookmarks-changed".
 */

#ifdef __cplusplus
}
#endif
#endif /* PURE_READER_H */

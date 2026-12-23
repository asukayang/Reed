package com.purereader.host

import android.content.res.AssetManager
import android.net.Uri
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.json.JSONObject

// A session-specific base prevents another local process from enumerating the library.
// Book bodies travel from the native resource endpoint to the socket, never over RN.
internal class Resources(
  private val assets: AssetManager,
  private val load: (ByteArray) -> ReaderBridge.Resource?
) {
  private val address = InetAddress.getByName("127.0.0.1")
  private fun bind(port: Int) = ServerSocket().apply {
    reuseAddress = true
    bind(InetSocketAddress(address, port), 32)
  }
  private var server = bind(0)
  private val port = server.localPort
  private val host = "127.0.0.1:$port"
  private val origin = "http://$host"
  private val prefix = "/${UUID.randomUUID()}/"
  val url = origin + prefix
  private val pool = ThreadPoolExecutor(4, 4, 20, TimeUnit.SECONDS, ArrayBlockingQueue(48))
    .apply { allowCoreThreadTimeOut(true) }
  private var acceptor: Thread? = null

  @Synchronized fun restart() {
    if (acceptor?.isAlive == true && !server.isClosed) return
    if (server.isClosed) server = bind(port)
    val socket = server
    acceptor = thread(name = "reader-http", isDaemon = true) {
      try {
        while (!socket.isClosed) {
          val client = socket.accept()
          try {
            pool.execute { runCatching { client.use { serve(it) } } }
          } catch (_: java.util.concurrent.RejectedExecutionException) { client.close() }
        }
      } catch (_: java.io.IOException) { /* Rebind on foreground. */ }
      finally { socket.close() }
    }
  }
  fun stop() { server.close(); pool.shutdown() }

  private fun serve(socket: Socket) {
    socket.soTimeout = 5000
    val input = BufferedInputStream(socket.getInputStream())
    var budget = 32768
    fun line(): String {
      val buf = ByteArrayOutputStream()
      while (--budget > 0) {
        when (val c = input.read()) {
          -1 -> throw java.io.EOFException()
          10 -> return buf.toString("UTF-8").trimEnd('\r')
          else -> buf.write(c)
        }
      }
      error("HTTP header too long")
    }
    val request = line().split(' ')
    if (request.size != 3) return
    val (method, target) = request
    val headers = mutableMapOf<String,String>()
    while (true) {
      val item = line()
      if (item.isEmpty()) break
      headers[item.substringBefore(':').lowercase()] = item.substringAfter(':').trim()
    }
    val out = socket.getOutputStream().buffered()
    fun respond(status: Int, fields: Map<String,String> = emptyMap(), size: Long = 0,
                send: (OutputStream) -> Unit = {}) {
      val text = buildString {
        append("HTTP/1.1 $status Response\r\nConnection: close\r\n")
        append("X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n")
        for ((key, value) in fields) {
          require('\r' !in value && '\n' !in value)
          append("$key: $value\r\n")
        }
        if (fields.keys.none { it.equals("Content-Length",true) }) append("Content-Length: $size\r\n")
        append("\r\n")
      }
      out.write(text.toByteArray())
      if (method != "HEAD") send(out)
      out.flush()
    }
    if (method != "HEAD" && method != "GET") return respond(405)
    if (headers["host"] != host || headers["origin"]?.let { it != origin } == true ||
        !target.startsWith(prefix)) return respond(403)
    val path = target.removePrefix(prefix).substringBefore('?')
    if (path == "_reader-health") return respond(204)
    if (path.startsWith("reader/") || path.startsWith("pdf/")) {
      val name = Uri.decode(path)
      if (name.split('/').any { it == "." || it == ".." || it.isEmpty() } ||
          '\\' in name || '\u0000' in name) return respond(400)
      val file = try { assets.open(name, AssetManager.ACCESS_STREAMING) }
        catch (_: java.io.IOException) { return respond(404) }
      file.use {
        val fields = mutableMapOf("Content-Type" to mime(name), "Cache-Control" to "no-cache")
        if (name.endsWith(".html")) fields["Content-Security-Policy"] =
          "default-src 'self' blob: data:; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; " +
          "connect-src 'self'; worker-src 'self' blob:; frame-src blob:; object-src 'none'; base-uri 'none'"
        respond(200, fields, file.available().toLong()) { file.copyTo(it, 65536) }
      }
      return
    }
    val ask = JSONObject().put("method", method).put("path", "/$path").put("origin", origin)
      .put("range", headers["range"] ?: JSONObject.NULL)
      .put("query", if ('?' in target) target.substringAfter('?') else JSONObject.NULL)
    val res = load(ask.toString().encodeToByteArray()) ?: return respond(503)
    val raw = JSONObject(res.headers?.decodeToString() ?: "{}")
    val fields = raw.keys().asSequence().associateWith { raw.getString(it) }.toMutableMap()
    fields["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline' 'self'; img-src data: blob: 'self'; font-src data: blob: 'self'; sandbox allow-same-origin"
    fields["Access-Control-Allow-Origin"] = origin
    fields["Access-Control-Expose-Headers"] = "Accept-Ranges, Content-Range, Content-Length"
    respond(res.status, fields, res.data?.size?.toLong() ?: 0) { out -> res.data?.let { out.write(it) } }
  }

  private fun mime(name: String) = when (name.substringAfterLast('.').lowercase()) {
    "html" -> "text/html; charset=utf-8"
    "mjs", "js" -> "text/javascript; charset=utf-8"
    "css" -> "text/css; charset=utf-8"
    "json" -> "application/json"
    "svg" -> "image/svg+xml"
    "jpg", "jpeg" -> "image/jpeg"
    "webp", "png", "gif" -> "image/" + name.substringAfterLast('.')
    "otf", "ttf", "woff", "woff2" -> "font/" + name.substringAfterLast('.')
    "wasm" -> "application/wasm"
    else -> "application/octet-stream"
  }
}

package com.purereader.host

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.OpenableColumns
import java.io.File
import java.io.IOException
import java.util.UUID

// Only app-owned copies reach Rust. Stage each tree as a single unit so
// an interrupted import cannot be indexed as a smaller, different book.
internal class Documents(context: Context) {
  private val resolver = context.contentResolver
  private val inbox = File(context.noBackupFilesDir, "imports").apply { mkdirs() }

  fun import(uris: List<Uri>, directory: Boolean): Map<String,Any> {
    val copied = mutableListOf<String>()
    val failed = mutableListOf<Map<String,String>>()
    for (uri in uris.distinct()) {
      val folder = File(inbox, UUID.randomUUID().toString())
      var label = "所选文件"
      try {
        require(uri.scheme == "content") { "不支持此文件提供方" }
        val id = if (directory) DocumentsContract.getTreeDocumentId(uri) else null
        val doc = if (id != null) DocumentsContract.buildDocumentUriUsingTree(uri, id) else uri
        val name = resolver.query(doc, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
          if (it.moveToFirst()) it.getString(0) else null
        } ?: throw IOException("无法读取文件名")
        label = name
        check(folder.mkdir()) { "无法创建导入目录" }
        val target = child(folder, name)
        if (id != null) tree(uri, id, target, 0, mutableSetOf()) else copy(uri, target)
        copied.add(target.absolutePath)
      } catch (e: Exception) {
        if (folder.isDirectory) folder.deleteRecursively()
        failed.add(mapOf("source" to label, "error" to (e.localizedMessage ?: "复制失败")))
      }
    }
    return mapOf("copied" to copied, "failed" to failed)
  }

  private fun child(parent: File, name: String): File {
    require(name.isNotEmpty() && name !in listOf(".", "..") &&
      name.none { it == '/' || it == '\\' || it == '\u0000' }) { "文件名不合法" }
    return File(parent, name)
  }

  private fun tree(uri: Uri, id: String, dest: File, depth: Int, seen: MutableSet<String>) {
    require(depth < 64 && seen.add(id)) { "文件夹嵌套过深或包含循环引用" }
    check(dest.mkdir()) { "目录重名或存储空间不足" }
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(uri, id)
    val cols = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE)
    val rows = resolver.query(children, cols, null, null, null)?.use { cursor ->
      val list = mutableListOf<Triple<String,String,String>>()
      while (cursor.moveToNext()) list.add(Triple(cursor.getString(0), cursor.getString(1), cursor.getString(2)))
      check(!cursor.extras.getBoolean(DocumentsContract.EXTRA_LOADING, false)) { "文件夹尚未加载完成，请重试" }
      list
    } ?: throw IOException("无法读取所选目录")
    for ((docId,name,type) in rows) {
      val file = child(dest, name)
      if (type == Document.MIME_TYPE_DIR) tree(uri, docId, file, depth+1, seen)
      else if (file.extension.lowercase() in setOf("jpg","jpeg","png","webp")) {
        copy(DocumentsContract.buildDocumentUriUsingTree(uri, docId), file)
      }
    }
  }

  private fun copy(uri: Uri, dest: File) {
    check(dest.createNewFile()) { "目录中文件重名" }
    val source = resolver.openInputStream(uri) ?: throw IOException("无法读取文件")
    source.use { input -> dest.outputStream().use { output -> input.copyTo(output, 131072) } }
  }
}

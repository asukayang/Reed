package com.purereader.host

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// Process lifetime, just like the Rust background workers. No Activity reference.
internal object ReaderBridge {
  init { System.loadLibrary("pure_reader_jni") }
  class Resource(val status: Int, val headers: ByteArray?, val data: ByteArray?)
  private external fun open(root: ByteArray, device: ByteArray): ByteArray
  private external fun call(handle: Long, command: ByteArray, args: ByteArray): ByteArray
  private external fun resource(handle: Long, ask: ByteArray): Resource?
  private external fun foreground(handle: Long, active: Boolean): ByteArray
  private external fun close(handle: Long)

  @Volatile var listener: ((String) -> Unit)? = null
  private lateinit var vault: Vault
  @Volatile private var session: Session? = null
  private class Session(val handle: Long, val server: Resources)
  private fun current() = checkNotNull(session) { "书库尚未初始化" }
  fun event(name: ByteArray) { listener?.invoke(name.decodeToString()) }
  fun secret(op: ByteArray, reference: ByteArray, value: ByteArray?): ByteArray {
    val result = try {
      vault.perform(op.decodeToString(), reference.decodeToString(), value)
    } catch (_: Exception) {
      JSONObject().put("ok", false).put("error", "无法访问 WebDAV 凭据，请重新输入密码")
    }
    return result.toString().encodeToByteArray()
  }
  private fun checked(bytes: ByteArray): JSONObject {
    val result = JSONObject(bytes.decodeToString())
    check(result.getBoolean("ok")) { result.optString("error", "书库操作失败") }
    return result
  }

  @Synchronized fun start(context: Context): String {
    session?.let { it.server.restart(); return it.server.url }
    vault = Vault(context.applicationContext)
    val root = File(context.noBackupFilesDir, "library").apply { mkdirs() }
    val handle = checked(open(root.absolutePath.encodeToByteArray(), Build.MODEL.encodeToByteArray())).getLong("value")
    try {
      val server = Resources(context.assets) { ask -> resource(handle, ask) }
      try {
        val args = JSONObject().put("baseUrl", server.url).toString()
        checked(call(handle, "set_resource_base".encodeToByteArray(), args.encodeToByteArray()))
        server.restart()
        session = Session(handle, server)
        return server.url
      } catch (e: Throwable) { server.stop(); throw e }
    } catch (e: Throwable) { close(handle); throw e }
  }

  fun invoke(name: String, args: String): String {
    require(name != "set_resource_base" && '\u0000' !in name)
    return call(current().handle, name.encodeToByteArray(), args.encodeToByteArray()).decodeToString()
  }
  fun setActive(active: Boolean) { checked(foreground(current().handle, active)) }
  fun restart() = current().server.restart()
}

private class Vault(context: Context) {
  private val prefs = context.getSharedPreferences("reader.secrets", Context.MODE_PRIVATE)
  private val alias = "pure-reader.webdav.v1"
  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(alias, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
      init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256).build())
    }.generateKey()
  }
  @Synchronized fun perform(op: String, ref: String, value: ByteArray?): JSONObject {
    val result = JSONObject().put("ok", true)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    when (op) {
      "set" -> {
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(ref.encodeToByteArray())
        val sealed = cipher.iv + cipher.doFinal(requireNotNull(value))
        check(prefs.edit().putString(ref, Base64.encodeToString(sealed, Base64.NO_WRAP)).commit())
      }
      "get" -> {
        val sealed = Base64.decode(requireNotNull(prefs.getString(ref, null)), Base64.NO_WRAP)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, 12))
        cipher.updateAAD(ref.encodeToByteArray())
        result.put("value", cipher.doFinal(sealed, 12, sealed.size - 12).decodeToString())
      }
      "delete" -> check(prefs.edit().remove(ref).commit())
      else -> error("无效的凭据操作")
    }
    return result
  }
}

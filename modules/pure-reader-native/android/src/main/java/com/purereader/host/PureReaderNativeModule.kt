package com.purereader.host

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.core.view.WindowCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

class PureReaderNativeModule : Module() {
  private data class Selection(val directory: Boolean, val promise: Promise)
  private val pending = AtomicReference<Selection?>()
  private val main = Handler(Looper.getMainLooper())
  private val events: (String) -> Unit = { name ->
    main.post { if (ReaderBridge.listener === eventsRef()) sendEvent("readerEvent", mapOf("name" to name)) }
  }
  private fun eventsRef() = events
  private val context get() = checkNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("PureReaderNative")
    Events("readerEvent")
    OnCreate { ReaderBridge.listener = events }
    OnDestroy {
      if (ReaderBridge.listener === events) ReaderBridge.listener = null
      pending.getAndSet(null)?.promise?.reject("ERR_CANCELLED","文件选择已取消",null)
    }
    AsyncFunction("initialize") { promise: Promise ->
      work(promise) { mapOf("resourceBaseUrl" to ReaderBridge.start(context)) }
    }
    AsyncFunction("invoke") { command: String, args: String, promise: Promise ->
      work(promise) { ReaderBridge.invoke(command, args) }
    }
    AsyncFunction("restartResources") { promise: Promise ->
      work(promise) { ReaderBridge.restart(); null }
    }
    AsyncFunction("setForeground") { active: Boolean, promise: Promise ->
      work(promise) { ReaderBridge.setActive(active); null }
    }
    Function("setNavigationBarDarkIcons") { darkIcons: Boolean ->
      main.post {
        val window = appContext.currentActivity?.window ?: return@post
        WindowCompat.getInsetsController(window, window.decorView).apply {
          isAppearanceLightStatusBars = darkIcons
          isAppearanceLightNavigationBars = darkIcons
        }
      }
      Unit
    }
    AsyncFunction("pickDocuments") { directory: Boolean, promise: Promise ->
      val state = Selection(directory, promise)
      if (!pending.compareAndSet(null, state)) promise.reject("ERR_BUSY","已有文件选择窗口",null)
      else main.post {
        try {
          val intent = if (directory) Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            else Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
              type = "*/*"
              addCategory(Intent.CATEGORY_OPENABLE)
              putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
          intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          @Suppress("DEPRECATION")
          checkNotNull(appContext.currentActivity).startActivityForResult(intent, PICK)
        } catch (e: Exception) {
          if (pending.compareAndSet(state, null)) promise.reject("ERR_PICK","无法打开文件选择器",e)
        }
      }
      Unit
    }
    OnActivityResult { _, payload ->
      if (payload.requestCode != PICK) return@OnActivityResult
      val state = pending.getAndSet(null) ?: return@OnActivityResult
      val items = mutableListOf<Uri>()
      if (payload.resultCode == Activity.RESULT_OK) {
        payload.data?.clipData?.let { clip ->
          repeat(clip.itemCount) { clip.getItemAt(it).uri?.let(items::add) }
        }
        payload.data?.data?.let(items::add)
      }
      work(state.promise) { Documents(context).import(items, state.directory) }
    }
  }

  private fun work(promise: Promise, block: () -> Any?) {
    workers.execute {
      try { promise.resolve(block()) }
      catch (e: Exception) { promise.reject("ERR_READER", e.message ?: "书库操作失败", e) }
    }
  }
  companion object {
    private const val PICK = 0x5052
    private val workers = Executors.newFixedThreadPool(4)
  }
}

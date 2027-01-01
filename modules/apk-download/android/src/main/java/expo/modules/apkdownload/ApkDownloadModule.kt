package expo.modules.apkdownload

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.os.ParcelFileDescriptor
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream

// Update downloads through Android's DownloadManager. The system's download
// service does the transfer, so it keeps going when the app is in the
// background, the screen is off or the app's process is stopped, and it
// shows its own progress notification. DownloadManager can only write to
// shared or app-specific external storage, so a finished file is copied into
// the app's cache, where the installer hand-off (expo-file-system's
// FileProvider) can reach it.
class ApkDownloadModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.AppContextLost()

  private val manager: DownloadManager
    get() = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager

  override fun definition() = ModuleDefinition {
    Name("ApkDownload")

    // Starts a download and returns its DownloadManager id.
    Function("start") { url: String, fileName: String, title: String, description: String, mimeType: String ->
      val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
        ?: throw IllegalStateException("No app storage for downloads")
      // DownloadManager adds a -1 suffix instead of overwriting.
      File(dir, fileName).delete()
      val request = DownloadManager.Request(Uri.parse(url))
        .setTitle(title)
        .setDescription(description)
        .setMimeType(mimeType)
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
        .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName)
        .setAllowedOverMetered(true)
        .setAllowedOverRoaming(true)
      manager.enqueue(request).toDouble()
    }

    // status: pending | running | paused | successful | failed | missing.
    // reason is DownloadManager's COLUMN_REASON (why it is paused or failed).
    Function("query") { id: Double ->
      val cursor = manager.query(DownloadManager.Query().setFilterById(id.toLong()))
      cursor.use { c ->
        if (!c.moveToFirst()) {
          mapOf("status" to "missing", "received" to 0.0, "total" to 0.0, "reason" to 0)
        } else {
          val status = when (c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))) {
            DownloadManager.STATUS_RUNNING -> "running"
            DownloadManager.STATUS_PAUSED -> "paused"
            DownloadManager.STATUS_SUCCESSFUL -> "successful"
            DownloadManager.STATUS_FAILED -> "failed"
            else -> "pending"
          }
          mapOf(
            "status" to status,
            "received" to c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)).toDouble(),
            "total" to c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)).toDouble(),
            "reason" to c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON))
          )
        }
      }
    }

    // Copies a finished download to a file:// destination in the app's own
    // storage, then removes it from DownloadManager (which deletes its copy).
    // Returns the number of bytes copied.
    AsyncFunction("moveTo") { id: Double, destination: String ->
      val path = Uri.parse(destination).path ?: throw IllegalArgumentException("Bad destination: $destination")
      val target = File(path)
      target.parentFile?.mkdirs()
      val tmp = File(target.path + ".part")
      var copied = 0L
      ParcelFileDescriptor.AutoCloseInputStream(manager.openDownloadedFile(id.toLong())).use { input ->
        FileOutputStream(tmp).use { output ->
          copied = input.copyTo(output)
        }
      }
      if (!tmp.renameTo(target)) {
        tmp.delete()
        throw IllegalStateException("Couldn't move the download into place")
      }
      manager.remove(id.toLong())
      copied.toDouble()
    }

    // Cancels a download, or clears a finished one, and deletes its file.
    Function("remove") { id: Double ->
      manager.remove(id.toLong()).toDouble()
    }
  }
}

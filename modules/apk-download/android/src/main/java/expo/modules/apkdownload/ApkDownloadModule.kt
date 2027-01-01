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
// background, the screen is off or the app's process is stopped. Progress shows
// in the app's own notification (ApkProgressService), or in DownloadManager's
// when the app isn't allowed to post one. DownloadManager can only write to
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

    // Whether the app may post the progress notification itself.
    Function("canShowProgress") {
      UpdateNotifications.allowed(context)
    }

    // Starts a download and returns its DownloadManager id. quiet hides
    // DownloadManager's own notification, for a download that showProgress
    // will follow.
    Function("start") { url: String, fileName: String, title: String, description: String, mimeType: String, quiet: Boolean ->
      val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
        ?: throw IllegalStateException("No app storage for downloads")
      // DownloadManager adds a -1 suffix instead of overwriting.
      File(dir, fileName).delete()
      val request = DownloadManager.Request(Uri.parse(url))
        .setTitle(title)
        .setDescription(description)
        .setMimeType(mimeType)
        .setNotificationVisibility(
          if (quiet) DownloadManager.Request.VISIBILITY_HIDDEN else DownloadManager.Request.VISIBILITY_VISIBLE
        )
        .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName)
        .setAllowedOverMetered(true)
        .setAllowedOverRoaming(true)
      manager.enqueue(request).toDouble()
    }

    // Shows a download's progress in the app's own notification, and on
    // Android 16 as a status bar chip, until it ends. False if Android
    // wouldn't start it.
    Function("showProgress") { id: Double, version: String, size: Double ->
      ApkProgressService.follow(context, id.toLong(), version, size.toLong())
    }

    // See DownloadSnapshot for the fields.
    Function("query") { id: Double ->
      val s = DownloadSnapshot.read(manager, id.toLong())
      mapOf(
        "status" to s.status,
        "received" to s.received.toDouble(),
        "total" to s.total.toDouble(),
        "reason" to s.reason
      )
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
      UpdateNotifications.clearResult(context)
      copied.toDouble()
    }

    // Cancels a download, or clears a finished one, and deletes its file.
    Function("remove") { id: Double ->
      UpdateNotifications.clearResult(context)
      manager.remove(id.toLong()).toDouble()
    }
  }
}

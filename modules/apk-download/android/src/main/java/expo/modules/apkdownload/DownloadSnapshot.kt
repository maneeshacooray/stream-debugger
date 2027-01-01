package expo.modules.apkdownload

import android.app.DownloadManager

/** One reading of a DownloadManager download. */
internal data class DownloadSnapshot(
  /** pending | running | paused | successful | failed | missing */
  val status: String,
  val received: Long,
  /** 0 or less until the server has said how big the file is. */
  val total: Long,
  /** DownloadManager's COLUMN_REASON: why it is paused or failed. */
  val reason: Int
) {
  companion object {
    fun read(manager: DownloadManager, id: Long): DownloadSnapshot {
      val missing = DownloadSnapshot("missing", 0, 0, 0)
      val cursor = manager.query(DownloadManager.Query().setFilterById(id)) ?: return missing
      return cursor.use { c ->
        if (!c.moveToFirst()) return@use missing
        DownloadSnapshot(
          status = when (c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))) {
            DownloadManager.STATUS_RUNNING -> "running"
            DownloadManager.STATUS_PAUSED -> "paused"
            DownloadManager.STATUS_SUCCESSFUL -> "successful"
            DownloadManager.STATUS_FAILED -> "failed"
            else -> "pending"
          },
          received = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)),
          total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)),
          reason = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON))
        )
      }
    }
  }
}

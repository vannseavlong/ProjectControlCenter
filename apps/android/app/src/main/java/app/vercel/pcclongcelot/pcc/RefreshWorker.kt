package app.vercel.pcclongcelot.pcc

import android.content.Context
import androidx.glance.appwidget.updateAll
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/** Fetches the summary and redraws the widget. Android's WorkManager floor for periodic work is 15 min. */
class RefreshWorker(private val context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val credentials = EncryptedPrefsSecretStore(context).load()
        if (credentials == null) {
            SnapshotCache.saveError(context, "Not set up")
        } else {
            try {
                val raw = fetchRaw(credentials)
                SnapshotCache.save(context, WidgetSummary.parse(raw), raw)
            } catch (e: SummaryException) {
                SnapshotCache.saveError(context, e.message ?: "Error")
            } catch (e: Exception) {
                SnapshotCache.saveError(context, "Offline")
                StatusWidget().updateAll(context)
                return Result.retry()
            }
        }
        StatusWidget().updateAll(context)
        return Result.success()
    }

    private fun fetchRaw(credentials: Credentials): String {
        val summary = SummaryClient.fetch(credentials)
        return summary.toJson()
    }

    companion object {
        private const val PERIODIC = "pcc-refresh-periodic"
        private const val ONCE = "pcc-refresh-once"
        private val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        fun schedule(context: Context) {
            val request = PeriodicWorkRequestBuilder<RefreshWorker>(15, TimeUnit.MINUTES).setConstraints(network).build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
        }

        fun refreshNow(context: Context) {
            val request = OneTimeWorkRequestBuilder<RefreshWorker>().setConstraints(network).build()
            WorkManager.getInstance(context).enqueueUniqueWork(ONCE, ExistingWorkPolicy.REPLACE, request)
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
        }
    }
}

/** Wakes all Render backends via the widget API, then refreshes the widget. Runs off the tap callback, which only gets a few seconds. */
class WakeWorker(private val context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val credentials = EncryptedPrefsSecretStore(context).load()
        if (credentials == null) {
            SnapshotCache.setWakeState(context, "not set up")
        } else {
            try {
                val (woken, total) = WakeClient.wakeAll(credentials)
                SnapshotCache.setWakeState(context, "woke $woken/$total")
                runCatching {
                    val summary = SummaryClient.fetch(credentials)
                    SnapshotCache.save(context, summary, summary.toJson())
                }
            } catch (e: Exception) {
                SnapshotCache.setWakeState(context, (e.message ?: "failed").lowercase())
            }
        }
        StatusWidget().updateAll(context)
        return Result.success()
    }

    companion object {
        fun start(context: Context) {
            SnapshotCache.setWakeState(context, "waking")
            val request = OneTimeWorkRequestBuilder<WakeWorker>().setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build()
            WorkManager.getInstance(context).enqueueUniqueWork("pcc-wake", ExistingWorkPolicy.KEEP, request)
        }
    }
}

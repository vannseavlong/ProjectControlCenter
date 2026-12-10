package app.vercel.pcclongcelot.pcc

import android.content.Context
import java.net.HttpURLConnection
import java.net.URL

class SummaryException(message: String) : Exception(message)

object SummaryClient {
    /** `GET {base}/api/widget/summary` with the widget bearer token. Blocking — call from a worker/IO dispatcher. */
    fun fetch(credentials: Credentials, limit: Int = 12): WidgetSummary {
        val url = URL("${credentials.baseUrl.trim().trimEnd('/')}/api/widget/summary?limit=$limit")
        val conn = url.openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 15_000
            conn.readTimeout = 20_000
            conn.setRequestProperty("Authorization", "Bearer ${credentials.token}")
            when (val code = conn.responseCode) {
                200 -> Unit
                401 -> throw SummaryException("Token rejected")
                else -> throw SummaryException("HTTP $code")
            }
            val summary = WidgetSummary.parse(conn.inputStream.bufferedReader().use { it.readText() })
            if (summary.version != SUPPORTED_VERSION) throw SummaryException("Update app")
            return summary
        } finally {
            conn.disconnect()
        }
    }
}

object WakeClient {
    /** `POST {base}/api/widget/wake` — can take up to ~60s while Render services boot. Blocking. */
    fun wakeAll(credentials: Credentials): Pair<Int, Int> {
        val conn = URL("${credentials.baseUrl.trim().trimEnd('/')}/api/widget/wake").openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 15_000
            conn.readTimeout = 75_000
            conn.setRequestProperty("Authorization", "Bearer ${credentials.token}")
            when (val code = conn.responseCode) {
                200 -> Unit
                401 -> throw SummaryException("Token rejected")
                429 -> throw SummaryException("Wait a moment")
                else -> throw SummaryException("HTTP $code")
            }
            val o = org.json.JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            return o.getInt("woken") to o.getInt("total")
        } finally {
            conn.disconnect()
        }
    }
}

/** Last good snapshot (no secrets in it) plus the last refresh error, so a failed refresh shows stale data, not blank. */
object SnapshotCache {
    private const val PREFS = "pcc_cache"

    fun save(context: Context, summary: WidgetSummary, rawJson: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("summary", rawJson).remove("error").apply()
    }

    fun saveError(context: Context, message: String) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("error", message).apply()
    }

    fun load(context: Context): WidgetSummary? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("summary", null)?.let {
            runCatching { WidgetSummary.parse(it) }.getOrNull()
        }

    /** Transient wake state: "waking", "woke 3/3", or an error. Expires so it can never stick (waking: 2 min, result: 10 min). */
    fun setWakeState(context: Context, state: String?) {
        val e = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (state == null) e.remove("wake").remove("wake_at") else e.putString("wake", state).putLong("wake_at", System.currentTimeMillis())
        e.apply()
    }

    fun wakeState(context: Context): String? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val state = prefs.getString("wake", null) ?: return null
        val age = System.currentTimeMillis() - prefs.getLong("wake_at", 0)
        val maxAge = if (state == "waking") 2 * 60_000L else 10 * 60_000L
        return if (age <= maxAge) state else null
    }

    fun lastError(context: Context): String? = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("error", null)

    fun clear(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }
}

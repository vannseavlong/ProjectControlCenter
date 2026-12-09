package app.vercel.pcclongcelot.pcc

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

data class Credentials(val baseUrl: String, val token: String)

/**
 * Where the API URL + widget token live. EncryptedSharedPreferences is deprecated upstream but
 * still works; keeping it behind this interface means it can be swapped for a Keystore-backed
 * implementation without touching the rest of the app.
 */
interface SecretStore {
    fun load(): Credentials?
    fun save(credentials: Credentials)
    fun clear()
}

class EncryptedPrefsSecretStore(context: Context) : SecretStore {
    private val prefs = EncryptedSharedPreferences.create(
        context.applicationContext,
        "pcc_secrets",
        MasterKey.Builder(context.applicationContext).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )

    override fun load(): Credentials? {
        val url = prefs.getString(KEY_URL, null)
        val token = prefs.getString(KEY_TOKEN, null)
        return if (url.isNullOrBlank() || token.isNullOrBlank()) null else Credentials(url, token)
    }

    override fun save(credentials: Credentials) {
        prefs.edit().putString(KEY_URL, credentials.baseUrl).putString(KEY_TOKEN, credentials.token).apply()
    }

    override fun clear() {
        prefs.edit().clear().apply()
    }

    private companion object {
        const val KEY_URL = "api_url"
        const val KEY_TOKEN = "api_token"
    }
}

/** Parses the `pcc1.<base64url({url,token})>` string produced by Settings → Widget access. */
object SetupString {
    fun parse(raw: String): Credentials? {
        val s = raw.trim()
        if (!s.startsWith("pcc1.")) return null
        return try {
            val bytes = android.util.Base64.decode(s.removePrefix("pcc1."), android.util.Base64.URL_SAFE or android.util.Base64.NO_PADDING)
            val o = org.json.JSONObject(String(bytes, Charsets.UTF_8))
            Credentials(o.getString("url"), o.getString("token"))
        } catch (_: Exception) {
            null
        }
    }
}

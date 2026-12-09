package app.vercel.pcclongcelot.pcc

import android.content.Context
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.glance.appwidget.updateAll
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(modifier = Modifier.fillMaxSize()) { SetupScreen(applicationContext) }
            }
        }
    }
}

@Composable
private fun SetupScreen(context: Context) {
    val store = remember { EncryptedPrefsSecretStore(context) }
    val scope = rememberCoroutineScope()
    var url by remember { mutableStateOf(store.load()?.baseUrl ?: BuildConfig.DEFAULT_APP_URL) }
    var token by remember { mutableStateOf("") }
    var setup by remember { mutableStateOf("") }
    var status by remember { mutableStateOf(if (store.load() == null) "Not configured" else "Configured") }
    var busy by remember { mutableStateOf(false) }

    fun saveAndTest(credentials: Credentials) {
        scope.launch {
            busy = true
            status = try {
                val summary = withContext(Dispatchers.IO) { SummaryClient.fetch(credentials) }
                store.save(credentials)
                SnapshotCache.save(context, summary, summary.toJson())
                RefreshWorker.schedule(context)
                StatusWidget().updateAll(context)
                token = ""
                "OK — ${summary.totals.up}/${summary.totals.projects} up"
            } catch (e: Exception) {
                "Failed: ${e.message ?: "network error"}"
            }
            busy = false
        }
    }

    Column(Modifier.safeDrawingPadding().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("PCC Widgets", style = MaterialTheme.typography.headlineSmall)
        Text("Create the token in the web app: Settings → Widget access. Then long-press the home screen → Widgets → PCC.", style = MaterialTheme.typography.bodySmall)

        OutlinedTextField(setup, { setup = it }, label = { Text("Setup string (pcc1.…)") }, modifier = Modifier.fillMaxWidth(), textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace))
        Button(onClick = {
            val c = SetupString.parse(setup)
            if (c == null) status = "Invalid setup string" else { url = c.baseUrl; token = c.token; setup = ""; saveAndTest(c) }
        }, enabled = setup.isNotBlank()) { Text("Apply") }

        OutlinedTextField(url, { url = it }, label = { Text("App URL") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        OutlinedTextField(token, { token = it }, label = { Text("Widget token (pcc_w_…)") }, singleLine = true, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { saveAndTest(Credentials(url.trim(), token.trim())) }, enabled = !busy && token.isNotBlank()) {
                Text(if (busy) "Testing…" else "Save & test")
            }
            OutlinedButton(onClick = {
                store.clear(); SnapshotCache.clear(context); RefreshWorker.cancel(context)
                scope.launch { StatusWidget().updateAll(context) }
                status = "Not configured"
            }) { Text("Remove") }
        }
        Text(status, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace))
    }
}

package app.vercel.pcclongcelot.pcc

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.action.ActionParameters
import androidx.glance.action.clickable
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.text.FontFamily
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

private val SMALL = DpSize(110.dp, 110.dp)
private val MEDIUM = DpSize(250.dp, 110.dp)
private val LARGE = DpSize(250.dp, 250.dp)
private val TALL = DpSize(250.dp, 360.dp)

class WakeAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        WakeWorker.start(context)
        StatusWidget().updateAll(context) // show "WAKING…" immediately
    }
}

class StatusWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = StatusWidget()

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        RefreshWorker.schedule(context)
        RefreshWorker.refreshNow(context)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        RefreshWorker.cancel(context)
    }
}

class StatusWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Responsive(setOf(SMALL, MEDIUM, LARGE, TALL))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val summary = SnapshotCache.load(context)
        val note = SnapshotCache.lastError(context)
        val wake = SnapshotCache.wakeState(context)
        provideContent { StatusContent(summary, note, wake) }
    }
}

private fun mono(color: Int, size: Int, bold: Boolean = false) = TextStyle(
    color = ColorProvider(Color(color)),
    fontSize = size.sp,
    fontFamily = FontFamily.Monospace,
    fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
)

@Composable
private fun StatusContent(summary: WidgetSummary?, note: String?, wake: String?) {
    val context = LocalContext.current
    val size = LocalSize.current
    val dm = context.resources.displayMetrics
    val density = dm.density
    val pal = HudPalette((context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES)

    // Keep bitmaps modest — app widget RemoteViews have a hard memory budget.
    val scale = minOf(density, 2f)
    val panel = HudRenderer.panel((size.width.value * scale).toInt().coerceAtLeast(2), (size.height.value * scale).toInt().coerceAtLeast(2), pal, scale)
    val open = Intent(Intent.ACTION_VIEW, Uri.parse(summary?.appUrl ?: BuildConfig.DEFAULT_APP_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    Box(
        modifier = GlanceModifier.fillMaxSize().background(ImageProvider(panel)).clickable(actionStartActivity(open)).padding(10.dp),
        contentAlignment = if (summary == null) Alignment.Center else Alignment.TopCenter,
    ) {
        if (summary == null) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text("PCC", style = mono(pal.accent, 14, true))
                Text((note ?: "No data").uppercase(), style = mono(pal.dim, 10))
            }
        } else when {
            // Every size shows: gauge, as many project rows as fit, the WAKE ALL chip and status.
            // Row counts are budgeted against each size bucket's fixed height (rows are 30dp, chrome ~100dp) —
            // Glance lays out for the bucket, not the live widget size, so overflowing it clips the bottom.
            // Big sizes: gauge + wake chip + status form a header at the TOP, project rows fill below.
            // The launcher can give a widget less height than its size bucket, so anything that has to
            // be clipped should be the lowest rows, never the button.
            size.height >= TALL.height -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Header(summary, pal, note, wake, scale, 96.dp)
                Spacer(GlanceModifier.height(6.dp))
                Rows(summary, pal, 6, scale)
            }
            size.height >= LARGE.height -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Header(summary, pal, note, wake, scale, 70.dp)
                Spacer(GlanceModifier.height(4.dp))
                Rows(summary, pal, 4, scale)
            }
            size.width >= MEDIUM.width -> Row(verticalAlignment = Alignment.CenterVertically) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Gauge(summary, pal, 70.dp, scale, wakeCaption(wake))
                    Spacer(GlanceModifier.height(2.dp))
                    WakeButton(pal, wake, scale)
                }
                Spacer(GlanceModifier.width(8.dp))
                Column(modifier = GlanceModifier.fillMaxWidth()) { Rows(summary, pal, 3, scale) }
            }
            else -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Gauge(summary, pal, 60.dp, scale, wakeCaption(wake))
                Spacer(GlanceModifier.height(2.dp))
                WakeButton(pal, wake, scale)
            }
        }
    }
}

@Composable
private fun Gauge(s: WidgetSummary, pal: HudPalette, dim: androidx.compose.ui.unit.Dp, scale: Float, caption: String = "HEALTH") {
    val px = (dim.value * scale).toInt()
    Box(contentAlignment = Alignment.Center, modifier = GlanceModifier.size(dim)) {
        Image(
            provider = ImageProvider(HudRenderer.gauge(px, s.totals.up, s.totals.projects, s.overall, pal)),
            contentDescription = "${s.totals.up} of ${s.totals.projects} healthy",
            modifier = GlanceModifier.size(dim),
        )
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text("${s.totals.up}/${s.totals.projects}", style = mono(pal.ink, (dim.value * 0.2f).toInt(), true))
            Text(caption, style = mono(pal.dim, (dim.value * 0.065f).toInt().coerceAtLeast(7)))
        }
    }
}

@Composable
private fun Rows(s: WidgetSummary, pal: HudPalette, count: Int, scale: Float) {
    val frame = HudRenderer.brackets((200 * scale).toInt(), (26 * scale).toInt(), pal, scale)
    s.projects.take(count).forEach { p ->
        val tone = pal.of(p.health)
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = GlanceModifier.fillMaxWidth().height(26.dp).background(ImageProvider(frame)).padding(horizontal = 8.dp),
        ) {
            Text("● ", style = mono(tone, 10))
            Text(p.name.uppercase(), style = mono(pal.ink, 11, true), maxLines = 1, modifier = GlanceModifier.defaultWeight())
            Text(p.telemetry, style = mono(tone, 9), maxLines = 1)
        }
        Spacer(GlanceModifier.height(4.dp))
    }
    if (s.projects.isEmpty()) Text("NO PROJECTS", style = mono(pal.dim, 10))
}

@Composable
private fun Footer(s: WidgetSummary, pal: HudPalette, note: String?) {
    Text(
        text = if (note != null) "STALE · ${note.uppercase()}" else "SYS ${s.overall.uppercase()}",
        style = mono(if (note != null) pal.warn else pal.dim, 8),
        maxLines = 1,
    )
}

/** "Wake all" action chip: starts WakeWorker; shows WAKING… / WOKE n/N / the error until the next tap. */
@Composable
private fun WakeButton(pal: HudPalette, wake: String?, scale: Float) {
    val frame = HudRenderer.brackets((90 * scale).toInt(), (20 * scale).toInt(), pal, scale)
    val busy = wake == "waking"
    Box(
        contentAlignment = Alignment.Center,
        modifier = GlanceModifier.width(90.dp).height(20.dp).background(ImageProvider(frame))
            .let { if (busy) it else it.clickable(actionRunCallback<WakeAction>()) },
    ) {
        Text(
            text = if (busy) "WAKING…" else "⚡ WAKE ALL",
            style = mono(if (busy) pal.warn else pal.accent, 9, true),
            maxLines = 1,
        )
    }
}

/** The wake result shows where the gauge says HEALTH, so the button itself always reads WAKE ALL. */
private fun wakeCaption(wake: String?): String =
    if (wake == null || wake == "waking") "HEALTH" else wake.uppercase().take(14)

@Composable
private fun Header(s: WidgetSummary, pal: HudPalette, note: String?, wake: String?, scale: Float, gauge: androidx.compose.ui.unit.Dp) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Gauge(s, pal, gauge, scale, wakeCaption(wake))
        Spacer(GlanceModifier.width(10.dp))
        Column {
            Footer(s, pal, note)
            Spacer(GlanceModifier.height(4.dp))
            WakeButton(pal, wake, scale)
        }
    }
}

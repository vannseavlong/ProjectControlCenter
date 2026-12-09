package app.vercel.pcclongcelot.pcc

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * "Engine HUD" drawing (Tasks/widgets-design.md). Glance can't draw custom shapes, so the panel,
 * gauge and bracket frames are rendered to bitmaps. Static frames only — the scan line is a still.
 */
class HudPalette(val dark: Boolean) {
    val panel = if (dark) Color.rgb(11, 16, 32) else Color.rgb(232, 242, 250)
    val accent = if (dark) Color.rgb(56, 212, 245) else Color.rgb(0, 128, 179) // darker in light mode for contrast
    val ink = if (dark) Color.rgb(237, 245, 252) else Color.rgb(10, 18, 33)
    val dim = if (dark) Color.rgb(158, 173, 199) else Color.rgb(71, 87, 112)
    val up = Color.rgb(61, 220, 132)
    val warn = Color.rgb(245, 184, 61)
    val down = Color.rgb(240, 89, 74)
    val unknown = Color.rgb(140, 148, 168)

    fun of(h: Health) = when (h) { Health.UP -> up; Health.WARN -> warn; Health.DOWN -> down; Health.UNKNOWN -> unknown }
    fun ofOverall(o: String) = when (o) { "ok" -> up; "degraded" -> warn; else -> down }
}

private fun paint(color: Int, width: Float = 0f, style: Paint.Style = Paint.Style.STROKE) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color
    this.style = style
    strokeWidth = width
    strokeCap = Paint.Cap.ROUND
}

object HudRenderer {

    /** Glass panel: tinted fill, hex grid, static scan-line frame, accent edge. */
    fun panel(w: Int, h: Int, pal: HudPalette, density: Float): Bitmap {
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        val rect = RectF(1f, 1f, w - 1f, h - 1f)
        val radius = 16f * density
        c.drawRoundRect(rect, radius, radius, paint(withAlpha(pal.panel, if (pal.dark) 235 else 240), style = Paint.Style.FILL))

        c.save()
        val clip = Path().apply { addRoundRect(rect, radius, radius, Path.Direction.CW) }
        c.clipPath(clip)
        val glow = paint(Color.WHITE, style = Paint.Style.FILL)
        glow.shader = LinearGradient(0f, 0f, w * 0.6f, h * 0.6f, withAlpha(pal.accent, 40), Color.TRANSPARENT, Shader.TileMode.CLAMP)
        c.drawRect(0f, 0f, w.toFloat(), h.toFloat(), glow)

        val hex = paint(withAlpha(pal.accent, 24), 0.7f * density)
        val r = 13f * density
        val dh = r * sqrt(3f)
        var row = 0
        var y = 0f
        while (y < h + dh) {
            var x = if (row % 2 == 0) 0f else r * 1.5f
            while (x < w + r * 3) {
                val p = Path()
                for (i in 0 until 6) {
                    val a = i * Math.PI.toFloat() / 3
                    val px = x + r * cos(a); val py = y + r * sin(a)
                    if (i == 0) p.moveTo(px, py) else p.lineTo(px, py)
                }
                p.close()
                c.drawPath(p, hex)
                x += r * 3
            }
            y += dh / 2; row++
        }

        val scan = paint(Color.WHITE, style = Paint.Style.FILL)
        scan.shader = LinearGradient(0f, 0f, w.toFloat(), 0f, intArrayOf(Color.TRANSPARENT, withAlpha(pal.accent, 130), Color.TRANSPARENT), null, Shader.TileMode.CLAMP)
        c.drawRect(0f, h * 0.34f, w.toFloat(), h * 0.34f + 1.5f * density, scan)
        c.restore()

        c.drawRoundRect(rect, radius, radius, paint(withAlpha(pal.accent, 150), 1.2f * density))
        return bmp
    }

    /** Radial core: tick ring, health arc, glowing centre. Text is drawn by Glance on top. */
    fun gauge(size: Int, up: Int, total: Int, overall: String, pal: HudPalette): Bitmap {
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        val ratio = if (total > 0) min(1f, up.toFloat() / total) else 0f
        val tone = pal.ofOverall(overall)
        val cx = size / 2f
        val outer = size / 2f
        for (i in 0 until 60) {
            val a = i / 60.0 * 2 * Math.PI - Math.PI / 2
            val long = i % 5 == 0
            val r1 = outer * (if (long) 0.86f else 0.91f)
            val lit = i / 60f <= ratio
            val p = paint(if (lit) tone else withAlpha(pal.accent, if (long) 130 else 64), size * (if (long) 0.012f else 0.008f))
            c.drawLine(cx + (cos(a) * r1).toFloat(), cx + (sin(a) * r1).toFloat(), cx + (cos(a) * outer * 0.99f).toFloat(), cx + (sin(a) * outer * 0.99f).toFloat(), p)
        }
        val ringR = size * 0.34f
        val stroke = size * 0.06f
        val oval = RectF(cx - ringR, cx - ringR, cx + ringR, cx + ringR)
        c.drawArc(oval, 0f, 360f, false, paint(withAlpha(pal.accent, 46), stroke))
        val glow = paint(withAlpha(tone, 90), stroke * 1.9f)
        c.drawArc(oval, -90f, 360f * ratio, false, glow)
        c.drawArc(oval, -90f, 360f * ratio, false, paint(tone, stroke))
        c.drawCircle(cx, cx, size * 0.23f, paint(withAlpha(tone, 30), style = Paint.Style.FILL))
        c.drawCircle(cx, cx, size * 0.23f, paint(withAlpha(tone, 120), size * 0.006f))
        return bmp
    }

    /** L-shaped corner brackets (top-left + bottom-right) framing a project row. */
    fun brackets(w: Int, h: Int, pal: HudPalette, density: Float): Bitmap {
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        val p = paint(withAlpha(pal.accent, 220), 1.4f * density)
        val l = 8f * density
        val s = 1f * density
        c.drawLine(s, s + l, s, s, p); c.drawLine(s, s, s + l, s, p)
        c.drawLine(w - s, h - s - l, w - s, h - s, p); c.drawLine(w - s, h - s, w - s - l, h - s, p)
        return bmp
    }

    private fun withAlpha(color: Int, alpha: Int) = Color.argb(alpha, Color.red(color), Color.green(color), Color.blue(color))
}

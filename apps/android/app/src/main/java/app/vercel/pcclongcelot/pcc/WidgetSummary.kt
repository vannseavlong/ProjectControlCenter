package app.vercel.pcclongcelot.pcc

import org.json.JSONObject

// Hand-mirrored from packages/types/src/widget.ts — keep in sync (bump `version` on breaking changes).
// Sample payload: packages/types/fixtures/widget-summary.json

const val SUPPORTED_VERSION = 1

enum class Health { UP, WARN, DOWN, UNKNOWN }

data class WidgetProject(
    val id: String,
    val name: String,
    val type: String, // "frontend" | "backend"
    val backend: String?, // up | down | sleeping | unknown
    val responseMs: Int?,
    val deploy: String?, // ready | building | error | canceled | unknown
    val updatedAt: String?,
) {
    val health: Health
        get() = when {
            backend != null -> when (backend) {
                "up" -> Health.UP
                "sleeping" -> Health.WARN
                "down" -> Health.DOWN
                else -> Health.UNKNOWN
            }
            else -> when (deploy) {
                "ready" -> Health.UP
                "building" -> Health.WARN
                "error", "canceled" -> Health.DOWN
                else -> Health.UNKNOWN
            }
        }

    /** Monospace telemetry text, e.g. "LAT 142ms" or "DEPLOY READY". */
    val telemetry: String
        get() = if (backend != null) {
            when (backend) {
                "up" -> responseMs?.let { "LAT ${it}ms" } ?: "ONLINE"
                "sleeping" -> "SLEEPING"
                "down" -> "OFFLINE"
                else -> "NO SIGNAL"
            }
        } else {
            "DEPLOY ${(deploy ?: "unknown").uppercase()}"
        }
}

data class WidgetTotals(val projects: Int, val up: Int, val down: Int, val sleeping: Int, val unknown: Int)

data class WidgetSummary(
    val version: Int,
    val generatedAt: String,
    val overall: String, // ok | degraded | down
    val totals: WidgetTotals,
    val projects: List<WidgetProject>,
    val appUrl: String,
) {
    fun toJson(): String = JSONObject().apply {
        put("version", version)
        put("generatedAt", generatedAt)
        put("overall", overall)
        put("totals", JSONObject().apply {
            put("projects", totals.projects); put("up", totals.up); put("down", totals.down)
            put("sleeping", totals.sleeping); put("unknown", totals.unknown)
        })
        put("projects", org.json.JSONArray().apply {
            projects.forEach { p ->
                put(JSONObject().apply {
                    put("id", p.id); put("name", p.name); put("type", p.type)
                    put("backend", p.backend ?: JSONObject.NULL)
                    put("responseMs", p.responseMs ?: JSONObject.NULL)
                    put("deploy", p.deploy ?: JSONObject.NULL)
                    put("updatedAt", p.updatedAt ?: JSONObject.NULL)
                })
            }
        })
        put("appUrl", appUrl)
    }.toString()

    companion object {
        fun parse(json: String): WidgetSummary {
            val o = JSONObject(json)
            val t = o.getJSONObject("totals")
            val arr = o.getJSONArray("projects")
            return WidgetSummary(
                version = o.getInt("version"),
                generatedAt = o.getString("generatedAt"),
                overall = o.getString("overall"),
                totals = WidgetTotals(t.getInt("projects"), t.getInt("up"), t.getInt("down"), t.getInt("sleeping"), t.getInt("unknown")),
                projects = (0 until arr.length()).map { i ->
                    val p = arr.getJSONObject(i)
                    WidgetProject(
                        id = p.getString("id"),
                        name = p.getString("name"),
                        type = p.getString("type"),
                        backend = p.optStringOrNull("backend"),
                        responseMs = if (p.isNull("responseMs")) null else p.getInt("responseMs"),
                        deploy = p.optStringOrNull("deploy"),
                        updatedAt = p.optStringOrNull("updatedAt"),
                    )
                },
                appUrl = o.getString("appUrl"),
            )
        }

        val SAMPLE: WidgetSummary = parse(
            """{"version":1,"generatedAt":"2026-12-10T09:30:00.000Z","overall":"degraded",
            "totals":{"projects":4,"up":2,"down":0,"sleeping":1,"unknown":1},
            "projects":[
              {"id":"p_api","name":"core-api","type":"backend","backend":"sleeping","responseMs":null,"deploy":null,"updatedAt":"2026-12-10T09:20:00.000Z"},
              {"id":"p_web","name":"marketing-site","type":"frontend","backend":null,"responseMs":null,"deploy":"ready","updatedAt":"2026-12-10T09:20:00.000Z"},
              {"id":"p_auth","name":"auth-service","type":"backend","backend":"up","responseMs":142,"deploy":null,"updatedAt":"2026-12-10T09:20:00.000Z"},
              {"id":"p_docs","name":"docs","type":"frontend","backend":null,"responseMs":null,"deploy":"unknown","updatedAt":null}],
            "appUrl":"https://pcclongcelot.vercel.app"}""",
        )
    }
}

private fun JSONObject.optStringOrNull(key: String): String? = if (isNull(key)) null else getString(key)

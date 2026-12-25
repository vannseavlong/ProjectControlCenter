import { defineAccessToken } from "@/lib/access-token";

/** Settings keys owned by the widget token. The generic /api/settings route refuses to write these. */
export const WIDGET_TOKEN_KEY_PREFIX = "widget_token_";

export const widgetToken = defineAccessToken("pcc_w_", WIDGET_TOKEN_KEY_PREFIX);

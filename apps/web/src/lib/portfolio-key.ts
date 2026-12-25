import { defineAccessToken } from "@/lib/access-token";

/** Settings keys owned by the portfolio update key. The generic /api/settings route refuses to write these. */
export const PORTFOLIO_KEY_PREFIX = "portfolio_key_";

/** Opens `PUT /api/portfolio-sync` and nothing else. */
export const portfolioKey = defineAccessToken("pcc_p_", PORTFOLIO_KEY_PREFIX);

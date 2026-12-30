import { baseConfig } from "@pcc/config/eslint";
import { reactConfig } from "@pcc/config/eslint-react";

const config = [{ ignores: ["src-tauri/**", "dist/**"] }, ...baseConfig, ...reactConfig];

export default config;

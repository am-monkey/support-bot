import * as dotenv from "dotenv";

dotenv.config();

export interface BotConfig {
  TOKEN: string;
  DEV_ID: number;
  GROUP_ID: number;
  BOT_EMOJI_ID: string;
}

export interface RedisConfig {
  HOST: string;
  PORT: number;
  DB: number;
}

export interface SupabaseConfig {
  URL: string;
  KEY: string;
}

export interface AiConfig {
  ANTHROPIC_API_KEY: string;
  VOYAGE_API_KEY: string;
  MODEL: string;
  /** Thinking depth / token spend: low | medium | high | xhigh | max. */
  EFFORT: "low" | "medium" | "high" | "xhigh" | "max";
  EMBEDDING_MODEL: string;
  TOP_K: number;
  MATCH_THRESHOLD: number;
  /** Escalate to an operator when the model's confidence is below this (0..1). */
  CONFIDENCE_THRESHOLD: number;
  /** Escalate to an operator when top KB relevance is below this (0..1). */
  ESCALATE_SIMILARITY: number;
  /** After an operator replies, the AI stays silent for this many minutes. */
  OPERATOR_PAUSE_MINUTES: number;
}

/**
 * TSPU check on connection complaints: runs krugvpn-bot's
 * ops/tspu-watch/tspu_watch.py on its host over SSH. The host restricts the
 * key to that script (authorized_keys command=), see its docstring.
 */
export interface TspuConfig {
  SSH_HOST: string;
  SSH_PORT: number;
  SSH_USER: string;
  /** Base64 of the private key. */
  SSH_KEY_B64: string;
  /** known_hosts line(s) for SSH_HOST (`ssh-keyscan` output): the host key is checked strictly. */
  SSH_KNOWN_HOSTS: string;
  /** Chat that holds the infra topic; the bot must be a member to post and get button taps. */
  INFRA_CHAT_ID: number;
  /** Thread id of the infra topic; 0 = General. */
  INFRA_TOPIC_ID: number;
  /** At most one check per this many minutes, however many users complain. */
  CHECK_COOLDOWN_MINUTES: number;
}

export interface Config {
  bot: BotConfig;
  redis: RedisConfig;
  supabase: SupabaseConfig;
  ai: AiConfig;
  /** null when TSPU_SSH_HOST is unset: the check is off. */
  tspu: TspuConfig | null;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optionalEnv(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === "" ? fallback : value;
}

/** Parses a numeric env value, failing fast at startup on typos or bad ranges. */
function toNumber(
  name: string,
  raw: string,
  valid: (n: number) => boolean,
): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || !valid(n)) {
    throw new Error(`Invalid value for environment variable ${name}: "${raw}"`);
  }
  return n;
}

const isInt = Number.isInteger;
const isPositiveInt = (n: number): boolean => isInt(n) && n > 0;
const isNonNegative = (n: number): boolean => n >= 0;
const isUnit = (n: number): boolean => n >= 0 && n <= 1;

const EFFORTS: readonly AiConfig["EFFORT"][] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

function effortEnv(name: string, fallback: AiConfig["EFFORT"]): AiConfig["EFFORT"] {
  const raw = optionalEnv(name, fallback);
  if (!(EFFORTS as readonly string[]).includes(raw)) {
    throw new Error(
      `Invalid value for environment variable ${name}: "${raw}" (expected ${EFFORTS.join(" | ")})`,
    );
  }
  return raw as AiConfig["EFFORT"];
}

function loadTspu(groupId: number): TspuConfig | null {
  const host = optionalEnv("TSPU_SSH_HOST", "");
  if (!host) {
    return null;
  }
  return {
    SSH_HOST: host,
    SSH_PORT: toNumber("TSPU_SSH_PORT", optionalEnv("TSPU_SSH_PORT", "22"), isPositiveInt),
    SSH_USER: optionalEnv("TSPU_SSH_USER", "root"),
    SSH_KEY_B64: requireEnv("TSPU_SSH_KEY_B64"),
    SSH_KNOWN_HOSTS: requireEnv("TSPU_SSH_KNOWN_HOSTS"),
    INFRA_CHAT_ID: toNumber(
      "TSPU_INFRA_CHAT_ID",
      optionalEnv("TSPU_INFRA_CHAT_ID", String(groupId)),
      isInt,
    ),
    INFRA_TOPIC_ID: toNumber(
      "TSPU_INFRA_TOPIC_ID",
      optionalEnv("TSPU_INFRA_TOPIC_ID", "0"),
      (n) => isInt(n) && n >= 0,
    ),
    CHECK_COOLDOWN_MINUTES: toNumber(
      "TSPU_CHECK_COOLDOWN_MINUTES",
      optionalEnv("TSPU_CHECK_COOLDOWN_MINUTES", "15"),
      isPositiveInt,
    ),
  };
}

function loadConfig(): Config {
  const groupId = toNumber("BOT_GROUP_ID", requireEnv("BOT_GROUP_ID"), isInt);
  return {
    bot: {
      TOKEN: requireEnv("BOT_TOKEN"),
      DEV_ID: toNumber("BOT_DEV_ID", requireEnv("BOT_DEV_ID"), isInt),
      GROUP_ID: groupId,
      BOT_EMOJI_ID: requireEnv("BOT_EMOJI_ID"),
    },
    redis: {
      HOST: requireEnv("REDIS_HOST"),
      PORT: toNumber("REDIS_PORT", requireEnv("REDIS_PORT"), isPositiveInt),
      DB: toNumber("REDIS_DB", requireEnv("REDIS_DB"), (n) => isInt(n) && n >= 0),
    },
    supabase: {
      URL: requireEnv("SUPABASE_URL"),
      KEY: requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
    },
    ai: {
      ANTHROPIC_API_KEY: requireEnv("ANTHROPIC_API_KEY"),
      VOYAGE_API_KEY: requireEnv("VOYAGE_API_KEY"),
      MODEL: optionalEnv("AI_MODEL", "claude-sonnet-5"),
      EFFORT: effortEnv("AI_EFFORT", "low"),
      EMBEDDING_MODEL: optionalEnv("AI_EMBEDDING_MODEL", "voyage-3.5"),
      TOP_K: toNumber("AI_TOP_K", optionalEnv("AI_TOP_K", "5"), isPositiveInt),
      MATCH_THRESHOLD: toNumber(
        "AI_MATCH_THRESHOLD",
        optionalEnv("AI_MATCH_THRESHOLD", "0.3"),
        isUnit,
      ),
      CONFIDENCE_THRESHOLD: toNumber(
        "AI_CONFIDENCE_THRESHOLD",
        optionalEnv("AI_CONFIDENCE_THRESHOLD", "0.7"),
        isUnit,
      ),
      ESCALATE_SIMILARITY: toNumber(
        "AI_ESCALATE_SIMILARITY",
        optionalEnv("AI_ESCALATE_SIMILARITY", "0.5"),
        isUnit,
      ),
      // 0 disables the pause.
      OPERATOR_PAUSE_MINUTES: toNumber(
        "AI_OPERATOR_PAUSE_MINUTES",
        optionalEnv("AI_OPERATOR_PAUSE_MINUTES", "30"),
        isNonNegative,
      ),
    },
    tspu: loadTspu(groupId),
  };
}

export const config: Config = loadConfig();

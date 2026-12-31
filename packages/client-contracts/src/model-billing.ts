import { z } from "zod";

export const RRCODEX_APP = "rrcodex";
export const visionInputSchema = z.object({ image: z.string().min(1) }).strict();
export const visionResultSchema = z.object({ description: z.string().min(1).max(65536) });
export const FLASH_CONTEXT_TOKENS = 1_048_576;
export const FLASH_DEFAULT_OUTPUT_TOKENS = 65_536;
export const FLASH_MAX_OUTPUT_TOKENS = 131_072;
export const NANO_PER_CENT = 10_000_000;
export const INVITATION_TOKENS = 1_000_000;
export const INVITATION_DEFAULT_DAYS = 30;
export const INVITATION_NETWORK_LIMIT = 3;
export const INVITATION_NETWORK_DAYS = 30;
export const invitationCodeSchema = z.string().regex(/^[a-zA-Z0-9_-]{22}$/);
export const DAILY_CLAIM_TOKENS = 100_000;
export const DAILY_CLAIM_DEFAULT_DAYS = 7;
export const couponSourceSchema = z.enum(["registration", "targeted", "invitation", "daily_claim"]);
export type CouponSource = z.infer<typeof couponSourceSchema>;
const integer = z.number().int().nonnegative();
const price = z.number().int().min(1).max(100_000);
// 每 Token 十亿分之一元，亦即每百万 Token 的千分之一元。
export const modelRatesSchema = z
  .object({
    input: price,
    cached: price,
    output: price,
  })
  .strict();
export type ModelRates = z.infer<typeof modelRatesSchema>;
export const MODEL_PEAK_WINDOWS = [
  [9, 12],
  [14, 18],
] as const;
export const MODEL_PEAK_TIME_TEXT = MODEL_PEAK_WINDOWS.map(([start, end]) =>
  [start, end].map((hour) => String(hour).padStart(2, "0") + ":00").join("–"),
).join("、");
export const modelRatePeriodSchema = z.enum(["peak", "offPeak"]);
export type ModelRatePeriod = z.infer<typeof modelRatePeriodSchema>;
export const modelPeriodNames = { peak: "高峰", offPeak: "非高峰" } as const;
export const modelLimitsSchema = z
  .object({
    dailyLimitCents: z.number().int().min(0).max(500000).nullable(),
  })
  .strict();
export const modelGrantSchema = z
  .object({ machineId: z.string().min(1).max(64), enabled: z.boolean() })
  .strict();
export const modelSummarySchema = modelLimitsSchema.extend({
  enabled: z.boolean(),
  // Existing clients read the rate in effect at the time of this query.
  rates: modelRatesSchema,
  ratePeriod: modelRatePeriodSchema,
  ratePeriodRemainingMs: z.number().int().positive().max(86_400_000),
  peakRates: modelRatesSchema,
  offPeakRates: modelRatesSchema,
  availableCents: integer,
  todayNano: integer,
  monthNano: integer,
  remainderNano: integer,
  pendingCents: integer,
  availableTokens: integer,
  reservedTokens: integer,
  nextExpiry: z.iso.datetime().nullable(),
  grantedMachineIds: z.array(z.string()),
});
export const invitationCampaignSchema = z.object({
  id: z.string(),
  tokens: z.literal(INVITATION_TOKENS),
  days: z.number().int().positive(),
  endsAt: z.iso.datetime(),
});
export const invitationStatusSchema = z.object({ campaign: invitationCampaignSchema.nullable() });
export const invitationLinkSchema = z.object({
  campaign: invitationCampaignSchema,
  shareUrl: z.url(),
  kind: z.enum(["personal", "domain"]),
  domainFallback: z.literal(true).optional().describe("推广员暂用普通邀请链接，不产生推广分佣"),
  rewardedCount: integer,
  totalTokens: integer,
});
export type InvitationStatus = z.infer<typeof invitationStatusSchema>;
export type InvitationLink = z.infer<typeof invitationLinkSchema>;

const claimDay = z.iso.date().describe("服务端确定的北京时间领取日期");
const dailyReward = z.object({
  tokens: z.literal(DAILY_CLAIM_TOKENS),
  days: z.number().int().positive(),
});
const dailyClaimCampaign = dailyReward.extend({ id: z.ulid(), endsAt: z.iso.datetime() });
export const dailyClaimStatusSchema = z.object({
  day: claimDay,
  serverTime: z.iso.datetime(),
  resetsAt: z.iso.datetime(),
  claimed: z.boolean(),
  campaign: dailyClaimCampaign.nullable(),
});
export const dailyClaimInputSchema = z
  .object({
    day: claimDay,
    campaignId: z.ulid(),
  })
  .strict();
export const dailyClaimResultSchema = dailyReward.extend({
  day: claimDay,
  couponId: z.string(),
  expiresAt: z.iso.datetime(),
  created: z.boolean().describe("仅本次请求新发券时为 true"),
});
export type DailyClaimStatus = z.infer<typeof dailyClaimStatusSchema>;
export type DailyClaimInput = z.infer<typeof dailyClaimInputSchema>;
export type DailyClaimResult = z.infer<typeof dailyClaimResultSchema>;

export const registrationOfferSchema = z.object({
  tokens: z.number().int().positive(),
  days: z.number().int().positive(),
  endsAt: z.iso.datetime(),
});
export const registrationOfferQuerySchema = z.object({
  includeInvitation: z.literal("1").optional().describe("同时预览邀请人奖励"),
  includeDailyClaim: z.literal("1").optional().describe("同时预览每日领取奖励"),
});
export const registrationOfferResponseSchema = z.object({
  offer: registrationOfferSchema.nullable(),
  invitation: invitationCampaignSchema.pick({ tokens: true, endsAt: true }).optional(),
  dailyClaim: dailyClaimCampaign.pick({ tokens: true, endsAt: true }).optional(),
});
export type RegistrationOfferQuery = z.infer<typeof registrationOfferQuerySchema>;
export type RegistrationOfferResponse = z.infer<typeof registrationOfferResponseSchema>;
export type RegistrationOffer = z.infer<typeof registrationOfferSchema>;

export const couponViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  source: couponSourceSchema,
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable(),
  tokens: integer,
  used: integer,
  reserved: integer,
  available: integer,
  status: z.enum(["available", "used", "revoked", "expired"]),
});
export const modelUsageSchema = z.object({
  input: integer,
  cached: integer.nullable(),
  output: integer,
});
export type ModelUsage = z.infer<typeof modelUsageSchema>;
export const MODEL_USAGE_VIEW = "tokens";
export const modelUsageQuerySchema = z.object({
  view: z.literal(MODEL_USAGE_VIEW).optional().describe("使用 tokens 读取不含逐笔单价的用量记录"),
  couponId: z.string().min(1).max(64).optional(),
  before: z
    .string()
    .regex(/^[1-9][0-9]{0,14}$/)
    .optional(),
});
export const usageViewSchema = modelUsageSchema.extend({
  id: z.string(),
  startedAt: z.iso.datetime(),
  machineId: z.string(),
  machineName: z.string(),
  state: z.enum(["reserved", "review", "ready", "settled", "released"]),
  // 仅当上游报告超出预留时补充用户侧可结算用量。
  billable: modelUsageSchema.optional(),
  couponTokens: integer,
  amountNano: integer,
  chargedCents: integer,
  coupons: z.array(z.object({ id: z.string(), tokens: integer })),
});
export const usagePageSchema = z.object({
  items: z.array(usageViewSchema),
  next: z.string().nullable(),
});
export type ModelSummary = z.infer<typeof modelSummarySchema>;
export type ModelCoupon = z.infer<typeof couponViewSchema>;
export type ModelUsagePage = z.infer<typeof usagePageSchema>;
export function modelUsageExceedsLimits(
  usage: ModelUsage | null,
  limits: { inputLimit: number; outputLimit: number },
) {
  return (
    !!usage &&
    (usage.input > limits.inputLimit ||
      usage.output > limits.outputLimit ||
      usage.input + usage.output > FLASH_CONTEXT_TOKENS)
  );
}

type ModelPricePrecision = "exact" | "cents";

// 页面按分展示，保留零费用与不足一分的区别。CLI 和定价核对仍使用原精度。
export function modelMoney(nano: number, precision: ModelPricePrecision = "exact") {
  if (precision === "cents") {
    if (nano > 0 && nano < NANO_PER_CENT) return "<¥0.01";
    return "¥" + (Math.round(nano / NANO_PER_CENT) / 100).toFixed(2);
  }
  return "¥" + (nano / 1_000_000_000).toFixed(9).replace(/(\.\d{2}\d*?)0+$/, "$1");
}
export function modelPricePerMillion(rate: number, precision: ModelPricePrecision) {
  if (precision === "cents") return modelMoney(rate * 1_000_000, precision);
  return "¥" + rate / 1000;
}
export function modelPriceText(rates: ModelRates, precision: ModelPricePrecision = "exact") {
  const price = (rate: number) => modelPricePerMillion(rate, precision);
  return `每百万 Token 输入 ${price(rates.input)}，缓存命中 ${price(rates.cached)}，输出 ${price(rates.output)}`;
}

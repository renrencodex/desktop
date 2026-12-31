"use client";
import { useCallback, useEffect, useRef, useState, type Ref } from "react";
import { useMutation, useQuery, useQueryClient, useInfiniteQuery } from "@tanstack/react-query";
import type { ApiClient } from "@cloud-machine/api-client";
import {
  modelMoney,
  modelPeriodNames,
  modelPricePerMillion,
  modelPriceText,
  MODEL_PEAK_TIME_TEXT,
  NANO_PER_CENT,
  type ModelSummary,
  type ModelCoupon,
  type ModelUsage,
} from "@cloud-machine/client-contracts";
import { DailyClaimCard } from "./daily-claim";

type Client = { api: ApiClient; accountId: string | undefined };
const number = (n: number) => n.toLocaleString("zh-CN");
const totalTokens = ({ input, output }: ModelUsage) => input + output;
const cash = (n: number) => modelMoney(n * NANO_PER_CENT, "cents");
const time = (iso: string, timeZone?: string) =>
  new Date(iso).toLocaleString("zh-CN", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
const subtle = "text-xs leading-5 text-muted-foreground";
const link =
  "relative z-10 text-xs text-foreground underline-offset-4 hover:underline focus-visible:underline disabled:opacity-50";
const card = "cm-panel min-w-0 space-y-3 p-4";
const message = (error: unknown) =>
  error instanceof Error ? error.message : "暂时无法加载，请稍后重试";
const summaryKey = (accountId: Client["accountId"]) =>
  ["model-billing", accountId, "summary"] as const;

export function useModelSummary({ api, accountId }: Client, enabled = true) {
  return useQuery({
    queryKey: summaryKey(accountId),
    queryFn: () => api.model.summary(),
    enabled: !!accountId && enabled,
    staleTime: (query) => Math.min(5000, query.state.data?.ratePeriodRemainingMs ?? 5000),
    refetchOnWindowFocus: true,
    refetchInterval: enabled ? 15000 : false,
    retry: false,
  });
}

function useRatePeriod(summary: ReturnType<typeof useModelSummary>) {
  const { data, dataUpdatedAt, refetch } = summary;
  const remaining = data?.ratePeriodRemainingMs;
  const [expiredUpdate, setExpiredUpdate] = useState<number>();
  useEffect(() => {
    if (!remaining) return;
    // 从该响应写入缓存时起算，重新打开页面不能重新获得完整的剩余时长。
    const timer = window.setTimeout(
      () => {
        setExpiredUpdate(dataUpdatedAt);
        void refetch({ cancelRefetch: false });
      },
      Math.max(0, dataUpdatedAt + remaining - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [dataUpdatedAt, remaining, refetch]);
  if (!data?.ratePeriod) return { label: "", current: undefined };
  if (expiredUpdate === dataUpdatedAt) {
    return { label: summary.isFetching ? "时段更新中" : "时段待刷新", current: undefined };
  }
  return { label: "当前" + modelPeriodNames[data.ratePeriod], current: data.ratePeriod };
}

export function ModelAppInfo({
  data,
  enabled,
  onOpen,
  onDetails,
  authorized,
  onRevoke,
}: {
  data: ModelSummary | undefined;
  enabled: boolean;
  onOpen: () => void;
  onDetails: () => void;
  authorized: boolean;
  onRevoke: () => void;
}) {
  if (!data) return <span className={subtle}>DeepSeek Flash</span>;
  const couponsOnly = data.dailyLimitCents === 0;
  const mode = couponsOnly
    ? "仅使用算力券"
    : data.availableTokens > 0
      ? "算力券抵扣中"
      : "余额按量计费";
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[11px] leading-4 text-muted-foreground">
      <div>DeepSeek Flash · {mode}</div>
      {data.availableTokens > 0 && (
        <div className="tabular-nums text-foreground">
          剩余算力 {number(data.availableTokens)} Token
        </div>
      )}
      {couponsOnly ? (
        <div>{data.availableTokens > 0 ? "券不足时不会扣余额" : "暂无可用算力券，不会扣余额"}</div>
      ) : (
        <>
          <div className="tabular-nums">可用余额 {cash(data.availableCents)}</div>
          {!authorized && <div>启用后优先用券，不足自动扣余额</div>}
        </>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {!data.enabled && <span>服务暂未开放</span>}
        {authorized ? (
          <button type="button" onClick={onRevoke} className={link}>
            撤销授权
          </button>
        ) : (
          data.enabled && (
            <button type="button" className={link} disabled={!enabled} onClick={onOpen}>
              启用并打开
            </button>
          )
        )}
        <button type="button" className={link} onClick={onDetails}>
          用量明细
        </button>
      </div>
    </div>
  );
}

function CashLimit({ data, api, accountId }: Client & { data: ModelSummary }) {
  const [edit, setEdit] = useState(false);
  const [amount, setAmount] = useState("");
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: (n: number | null) => api.model.setLimit(n),
    onSuccess: async (_, dailyLimitCents) => {
      const queryKey = summaryKey(accountId);
      // 取消保存前发起的概览请求，防止旧限额覆盖已确认的值。
      await client.cancelQueries({ queryKey, exact: true });
      // 只更新限额，不能延长同一份概览中当前计价时段的剩余时间。
      client.setQueryData<ModelSummary>(
        queryKey,
        (current) => current && { ...current, dailyLimitCents },
        { updatedAt: client.getQueryState(queryKey)?.dataUpdatedAt },
      );
      setEdit(false);
      void client.invalidateQueries({ queryKey, exact: true });
    },
  });
  const valid = /^\d+(\.\d{1,2})?$/.test(amount) && Number(amount) <= 5000;
  return (
    <div className="border-t border-[var(--cm-border)] pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>
          每日现金消费限额{" "}
          <span className="font-semibold tabular-nums">
            {data.dailyLimitCents === null ? "不限" : cash(data.dailyLimitCents)}
          </span>
        </span>
        {!edit && (
          <button
            type="button"
            className={link}
            onClick={() => {
              setEdit(true);
              setAmount(data.dailyLimitCents === null ? "" : String(data.dailyLimitCents / 100));
            }}
          >
            调整限额
          </button>
        )}
      </div>
      {edit && (
        <form
          className="mt-2 flex flex-wrap items-center gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !change.isPending) change.mutate(Math.round(Number(amount) * 100));
          }}
        >
          <input
            aria-label="每日现金消费限额（元）"
            className="w-36 rounded-md border border-[var(--cm-border)] bg-transparent px-2 py-1 text-sm"
            inputMode="decimal"
            placeholder="0 至 5000 元"
            value={amount}
            disabled={change.isPending}
            onChange={(e) => setAmount(e.target.value)}
          />
          <button type="submit" className="cm-button" disabled={!valid || change.isPending}>
            保存
          </button>
          {data.dailyLimitCents !== null && (
            <button
              type="button"
              className={link}
              disabled={change.isPending}
              onClick={() => change.mutate(null)}
            >
              设为不限
            </button>
          )}
          <button
            type="button"
            className={link}
            disabled={change.isPending}
            onClick={() => {
              change.reset();
              setEdit(false);
            }}
          >
            取消
          </button>
        </form>
      )}
      <p className={"mt-1 " + subtle}>
        仅限模型消费，北京时间零点重置。设为 0
        元时只用券。调整仅对新请求生效，已开始的请求仍按实际用量结算。
      </p>
      {change.isError && <p role="alert">{message(change.error)}</p>}
    </div>
  );
}

function MachineGrants({ api, accountId, ids }: Client & { ids: string[] }) {
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const machines = useQuery({
    queryKey: ["model-billing", accountId, "machines"],
    queryFn: () => api.machines.list(),
    enabled: expanded && !!accountId,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.model.setGrant(id, false),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: summaryKey(accountId) });
    },
  });
  return (
    <details className="min-w-0" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer">已授权云电脑（{ids.length}）</summary>
      <p className={"mt-2 " + subtle}>撤销后将拒绝该电脑的新请求，进行中的调用仍会结算。</p>
      {ids.map((id) => (
        <div className="mt-2 flex items-center justify-between gap-2" key={id}>
          <span className="break-all">{machines.data?.find((m) => m.id === id)?.name ?? id}</span>
          <button
            type="button"
            className={link + " shrink-0"}
            disabled={revoke.isPending}
            onClick={() => revoke.mutate(id)}
          >
            撤销授权
          </button>
        </div>
      ))}
      {revoke.isError && <p role="alert">{message(revoke.error)}</p>}
    </details>
  );
}

type SummaryProps = { data: ModelSummary; period: ReturnType<typeof useRatePeriod> };

function PriceTable({ data, period }: SummaryProps) {
  return (
    <table className="w-full table-fixed text-right tabular-nums">
      <caption className="pb-1.5 text-left font-medium">
        DeepSeek Flash 单价（元 / 百万 Token）
      </caption>
      <thead className="text-muted-foreground">
        <tr className="border-b border-[var(--cm-border)]">
          <th scope="col" className="px-2 py-1.5 text-left font-normal">
            时段
          </th>
          <th scope="col" className="px-2 font-normal">
            普通输入
          </th>
          <th scope="col" className="px-2 font-normal">
            缓存命中
          </th>
          <th scope="col" className="px-2 font-normal">
            输出
          </th>
        </tr>
      </thead>
      <tbody>
        {(["peak", "offPeak"] as const).map((key) => {
          const rates = key === "peak" ? data.peakRates : data.offPeakRates;
          return (
            <tr
              key={key}
              aria-current={period.current === key ? "true" : undefined}
              className="aria-[current=true]:bg-[var(--cm-accent-muted)] aria-[current=true]:font-medium"
            >
              <th scope="row" className="px-2 py-1.5 text-left font-medium">
                {modelPeriodNames[key]}
              </th>
              <td className="px-2">{modelPricePerMillion(rates.input, "cents")}</td>
              <td className="px-2">{modelPricePerMillion(rates.cached, "cents")}</td>
              <td className="px-2">{modelPricePerMillion(rates.output, "cents")}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function PricingRules({ data, period }: SummaryProps) {
  return (
    <details className="min-w-0">
      <summary className="w-fit cursor-pointer">
        单价与抵扣规则{period.label && ` · ${period.label}`}
      </summary>
      <div className="mt-3 grid min-w-0 gap-3 leading-5 lg:grid-cols-2 lg:gap-6">
        <div className="min-w-0">
          {data.peakRates && data.offPeakRates ? (
            <>
              <PriceTable data={data} period={period} />
              <p className={"mt-2 " + subtle}>
                北京时间 {MODEL_PEAK_TIME_TEXT} 为高峰，其余为非高峰。
              </p>
            </>
          ) : (
            <p className="tabular-nums">DeepSeek Flash · {modelPriceText(data.rates, "cents")}</p>
          )}
          <p className={subtle}>缓存命中属于输入，按缓存单价计费。推理计入输出。</p>
        </div>
        <dl className="grid grid-cols-[auto_1fr] content-start gap-x-3 gap-y-2 text-muted-foreground">
          <dt className="font-medium text-foreground">计价</dt>
          <dd>
            一次操作可能产生多笔 Token 用量，各笔单价可能不同。
            每次请求按开始时的单价结算，跨时段或中途调价均沿用原价。页面显示到分，计费保留原始精度。
          </dd>
          <dt className="font-medium text-foreground">用券</dt>
          <dd>先用最早到期的券，同一请求优先抵扣单价高的部分。输入和输出 Token 均按 1∶1 抵扣。</dd>
          <dt className="font-medium text-foreground">预留</dt>
          <dd>请求开始时预留算力券和所需余额，结算后释放多余部分。</dd>
          <dt className="font-medium text-foreground">扣款</dt>
          <dd>
            {data.dailyLimitCents === 0
              ? "当前限额为 0 元，新请求只用券，不扣余额。"
              : "券不足时，差额在限额内自动从余额扣除。累计满 1 分扣款，零头结转。"}
          </dd>
          <dt className="font-medium text-foreground">范围</dt>
          <dd>算力券仅限本账号使用，不可提现或转让。</dd>
        </dl>
      </div>
    </details>
  );
}

function Summary({ data, period, ...props }: Client & SummaryProps) {
  return (
    <section className={card}>
      <div className="grid grid-cols-2 gap-x-2 gap-y-4 sm:grid-cols-4">
        {(
          [
            ["剩余算力 · Token", number(data.availableTokens)],
            ["可用余额", cash(data.availableCents)],
            ["今日消费", modelMoney(data.todayNano, "cents")],
            ["本月消费", modelMoney(data.monthNano, "cents")],
          ] as const
        ).map(([title, value]) => (
          <div key={title} className="min-w-0">
            <div className={subtle}>{title}</div>
            <p className="mt-1 text-lg font-semibold tabular-nums wrap-anywhere">{value}</p>
          </div>
        ))}
      </div>
      {data.nextExpiry && <p className={subtle}>最近到期 {time(data.nextExpiry)}</p>}
      <div className={subtle}>
        {(data.reservedTokens > 0 || data.pendingCents > 0) && (
          <p>
            已预留 {number(data.reservedTokens)} Token · 冻结 {cash(data.pendingCents)}
          </p>
        )}
        {data.remainderNano > 0 && (
          <p>待扣零头 {modelMoney(data.remainderNano, "cents")}，累计满 1 分扣款。</p>
        )}
      </div>
      <CashLimit key={props.accountId} data={data} {...props} />
      <div className="space-y-3 border-t border-[var(--cm-border)] pt-3 text-xs">
        <PricingRules data={data} period={period} />
        {data.grantedMachineIds.length > 0 && (
          <MachineGrants ids={data.grantedMachineIds} {...props} />
        )}
      </div>
    </section>
  );
}

const couponLabels = { available: "可使用", used: "已用完", expired: "已过期", revoked: "已撤销" };
function CouponCard({
  coupon: c,
  select,
  target,
}: {
  coupon: ModelCoupon;
  select: () => void;
  target?: Ref<HTMLElement>;
}) {
  return (
    <article
      ref={target}
      tabIndex={target ? -1 : undefined}
      className="relative min-w-0 overflow-hidden rounded-xl border border-[var(--cm-border)] bg-[var(--cm-surface-panel)] p-4 focus:outline-2 focus:-outline-offset-2 focus:outline-[var(--cm-accent)]"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="truncate text-sm font-medium" title={c.name}>
          {c.name}
        </h3>
        <span className="shrink-0 rounded-md bg-[var(--cm-accent-muted)] px-2 py-1 text-xs">
          {couponLabels[c.status]}
        </span>
      </div>
      <p className="mt-4 text-xl font-semibold tabular-nums">
        {number(c.available)} <span className={subtle}>Token 可用</span>
      </p>
      <div className="mt-2 h-1 rounded-full bg-[var(--cm-surface-hover)]">
        <div
          className="h-full rounded-full bg-foreground"
          style={{ width: (100 * c.available) / c.tokens + "%" }}
        />
      </div>
      <p className={subtle}>
        总额 {number(c.tokens)} · 已用 {number(c.used)}
        {c.reserved ? " · 预留 " + number(c.reserved) : ""}
      </p>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-2 border-t border-dashed border-[var(--cm-border)] pt-3">
        <div className={subtle}>
          <div>
            {
              {
                invitation: "邀请注册奖励",
                registration: "注册赠送",
                daily_claim: "每日领取",
                targeted: "活动赠送",
              }[c.source]
            }{" "}
            {time(c.issuedAt)}
          </div>
          <div>到期时间 {time(c.expiresAt)}</div>
        </div>
        <button type="button" className={link} onClick={select}>
          抵扣记录
        </button>
      </div>
    </article>
  );
}

const stateText = {
  reserved: "已预留",
  ready: "等待结算",
  review: "待核对",
  settled: "已结算",
  released: "已释放",
};
function History({ api, accountId, coupon }: Client & { coupon?: ModelCoupon }) {
  const query = useInfiniteQuery({
    queryKey: ["model-billing", accountId, "usage", coupon?.id],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.model.usage(coupon?.id, pageParam),
    getNextPageParam: (p) => p.next,
    refetchInterval: 15000,
  });
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section className={card}>
      <h3 className="text-sm font-medium">
        {coupon ? coupon.name + " · 抵扣记录" : "全部用量"}
        <span className={subtle}>（北京时间）</span>
      </h3>
      {query.isError ? (
        <p role="alert">{message(query.error)}</p>
      ) : (
        !items.length && <p className={subtle}>{query.isPending ? "加载中…" : "暂无用量记录"}</p>
      )}
      {items.map((r) => (
        <details className="border-t border-[var(--cm-border)] pt-2 text-xs" key={r.id}>
          <summary className="cursor-pointer">
            <span className="inline-flex w-[calc(100%-1rem)] flex-wrap items-baseline gap-x-2 gap-y-1 align-top">
              <span className="min-w-0 basis-full wrap-anywhere sm:basis-auto">
                {time(r.startedAt, "Asia/Shanghai")} · {r.machineName}
              </span>
              {r.state === "settled" && (
                <span className="whitespace-nowrap text-muted-foreground tabular-nums">
                  结算用量 {number(totalTokens(r.billable ?? r))} Token
                </span>
              )}
              <span className="ml-auto tabular-nums">
                {r.state === "settled"
                  ? "抵扣 " +
                    number(
                      coupon
                        ? (r.coupons.find((c) => c.id === coupon.id)?.tokens ?? 0)
                        : r.couponTokens,
                    ) +
                    " Token · " +
                    modelMoney(r.amountNano, "cents")
                  : stateText[r.state]}
              </span>
            </span>
          </summary>
          <div className="mt-2 space-y-1 pl-4 text-muted-foreground">
            <p>
              {r.billable && `原始用量 ${number(totalTokens(r))} Token · `}
              输入 {number(r.input)}（
              {r.cached === null ? "未提供缓存明细" : "缓存命中 " + number(r.cached)}） · 输出{" "}
              {number(r.output)}
            </p>
            {r.billable && (
              <p>
                {r.state === "settled" ? "实际结算" : "最多结算"}输入 {number(r.billable.input)}
                {r.billable.cached !== null && `（缓存命中 ${number(r.billable.cached)}）`} · 输出{" "}
                {number(r.billable.output)}。超出预留的{" "}
                {number(totalTokens(r) - totalTokens(r.billable))} Token 由平台承担。
              </p>
            )}
            <p>
              合计抵扣 {number(r.couponTokens)} Token · 含历史零头实扣 {cash(r.chargedCents)}
            </p>
            <p className="break-all">流水号 {r.id}</p>
          </div>
        </details>
      ))}
      {query.hasNextPage && (
        <button
          type="button"
          className={link}
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          加载更多
        </button>
      )}
    </section>
  );
}

type CouponView = { showUsage: boolean; focusCouponId?: string | null };

export function ModelBillingPanel({
  onRecharge,
  showUsage,
  focusCouponId,
  ...client
}: Client & CouponView & { onRecharge: () => void }) {
  const summary = useModelSummary(client);
  const period = useRatePeriod(summary);
  return (
    <div className="space-y-4 text-foreground">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">我的算力券</h2>
        <button type="button" className="cm-button" onClick={onRecharge}>
          余额充值
        </button>
      </div>
      <DailyClaimCard />
      <p className={subtle}>
        人人Codex 按 Token 计费。
        {summary.data &&
          (summary.data.dailyLimitCents === 0
            ? "新请求仅使用算力券，额度不足时不会从余额扣款。"
            : "优先使用最早到期的算力券，不足部分在限额内自动使用账户余额。")}
      </p>
      {summary.isRefetchError && (
        <div role="status" className={"flex flex-wrap items-center gap-2 " + subtle}>
          概览刷新失败，余额和用量可能有延迟。
          <button
            type="button"
            className={link}
            disabled={summary.isFetching}
            onClick={() => void summary.refetch()}
          >
            重新加载概览
          </button>
        </div>
      )}
      {summary.data ? (
        <Summary data={summary.data} period={period} {...client} />
      ) : (
        <p className={subtle}>{summary.isError ? message(summary.error) : "加载中…"}</p>
      )}
      {/* 定位新券时仅重置下方分类和明细筛选，保留上方尚未保存的限额。 */}
      <CouponTabs
        key={focusCouponId || (showUsage ? "usage" : "active")}
        {...client}
        showUsage={showUsage}
        focusCouponId={focusCouponId}
        deferFocus={summary.isPending}
      />
    </div>
  );
}

function CouponTabs({
  showUsage,
  focusCouponId,
  deferFocus,
  ...client
}: Client & CouponView & { deferFocus: boolean }) {
  const coupons = useQuery({
    queryKey: ["model-billing", client.accountId, "coupons"],
    queryFn: () => client.api.model.coupons(),
    enabled: !!client.accountId,
    refetchInterval: 15000,
  });
  const [tab, setTab] = useState<"active" | "past" | "usage">(
    showUsage && !focusCouponId ? "usage" : "active",
  );
  const [selected, select] = useState<ModelCoupon>();
  const items = (coupons.data ?? [])
    .filter((c) => (c.status === "available") === (tab === "active"))
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  const pendingFocus = useRef(!!focusCouponId);
  const focusClaim = useCallback((node: HTMLElement | null) => {
    if (!node || !pendingFocus.current) return;
    // 首次概览和券列表都完成布局后再滚动，避免迟到的概览把新券挤出视口。
    // 后续轮询和用户手动切换分类不再抢焦点。
    const frame = requestAnimationFrame(() => {
      if (!pendingFocus.current) return;
      pendingFocus.current = false;
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <>
      <nav
        className="grid w-full grid-cols-3 gap-1 rounded-[12px] bg-[var(--cm-accent-muted)] p-1 sm:w-72"
        aria-label="算力券分类"
      >
        {(["active", "past", "usage"] as const).map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={t === tab}
            onClick={() => {
              pendingFocus.current = false;
              select(undefined);
              setTab(t);
            }}
            className="inline-flex h-10 min-w-0 items-center justify-center px-2 text-[13px] font-medium whitespace-nowrap text-muted-foreground motion-safe:transition-[color,background-color,box-shadow] hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground aria-pressed:bg-[var(--cm-surface-panel)] aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:shadow-sm sm:pointer-fine:h-8"
          >
            {{ active: "可使用", past: "历史券", usage: "用量明细" }[t]}
          </button>
        ))}
      </nav>
      {tab === "usage" ? (
        <History {...client} coupon={selected} />
      ) : coupons.isError ? (
        <p role="alert">{message(coupons.error)}</p>
      ) : items.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {items.map((c) => (
            <CouponCard
              key={c.id}
              coupon={c}
              target={!deferFocus && c.id === focusCouponId ? focusClaim : undefined}
              select={() => {
                pendingFocus.current = false;
                select(c);
                setTab("usage");
              }}
            />
          ))}
        </div>
      ) : (
        <div className={card + " text-center text-sm text-muted-foreground"}>
          {coupons.isPending ? "加载中…" : tab === "past" ? "还没有历史券" : "暂无可用算力券"}
        </div>
      )}
    </>
  );
}

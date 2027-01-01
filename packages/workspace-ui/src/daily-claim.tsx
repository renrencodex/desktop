"use client";

import { isApiError, type ApiClient } from "@cloud-machine/api-client";
import type { DailyClaimResult, DailyClaimStatus } from "@cloud-machine/client-contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, Gift, LoaderCircle, Ticket } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

import { useBackDismiss } from "./back-dismiss";
import type { InvitationButtonProps } from "./invitation/InvitationButton";
import styles from "./daily-claim.module.css";

type State = {
  campaign: DailyClaimStatus["campaign"];
  claimed: boolean;
  pending: boolean;
  isSubmitting: () => boolean;
  claim: () => void;
  reward: DailyClaimResult | null;
  dismiss: () => void;
  canReturnTomorrow: boolean;
};
const DailyClaim = createContext<State | null>(null);

/** 其他弹窗入口根据 busy 禁用，事件处理时还可检查本帧刚发起的领取。 */
export function useDailyClaimActivity() {
  const state = useContext(DailyClaim);
  return {
    busy: !!(state?.pending || state?.reward),
    isSubmitting: state?.isSubmitting,
  };
}

// 用服务端的剩余时长，避免客户端时区或本机时钟影响零点刷新。
function deadline(status: DailyClaimStatus, updatedAt: number) {
  const reset = Date.parse(status.resetsAt);
  const end = status.campaign ? Date.parse(status.campaign.endsAt) : reset;
  return updatedAt + Math.min(reset, end) - Date.parse(status.serverTime);
}

export function DailyClaimProvider({
  children,
  api,
  accountId,
  toastError,
  userErrorMessage,
}: Pick<InvitationButtonProps, "toastError" | "userErrorMessage"> & {
  children: ReactNode;
  api: ApiClient;
  accountId: string | undefined;
}) {
  const client = useQueryClient();
  const key = ["model-billing", accountId, "daily-claim"] as const;
  const { data, dataUpdatedAt, refetch } = useQuery({
    queryKey: key,
    queryFn: () => api.model.dailyClaimStatus(),
    enabled: !!accountId,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const [expired, setExpired] = useState<number>();
  const [reward, setReward] = useState<DailyClaimResult | null>(null);
  const until = data && deadline(data, dataUpdatedAt);
  useEffect(() => {
    if (!until) return;
    const timer = window.setTimeout(
      () => {
        setExpired(dataUpdatedAt);
        void refetch({ cancelRefetch: false });
      },
      Math.max(0, until - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [dataUpdatedAt, until, refetch]);

  const campaign = expired !== dataUpdatedAt ? (data?.campaign ?? null) : null;
  const submitting = useRef(false);
  const mutation = useMutation({
    mutationFn: api.model.claimDaily,
    // 离线期间不排队，恢复连接后由用户决定是否领取。
    networkMode: "always",
    retry: false,
  });
  const refreshBilling = async (part: "summary" | "coupons") => {
    const filter = { queryKey: ["model-billing", accountId, part], exact: true };
    // 首次加载尚无缓存时，直接 invalidate 会复用领取前尚未完成的请求。
    await client.cancelQueries(filter);
    await client.invalidateQueries(filter);
  };
  const claim = () => {
    if (!data || !campaign || data.claimed || submitting.current) return;
    if (!until || Date.now() >= until) {
      setExpired(dataUpdatedAt);
      void refetch();
      toastError("领取时间已更新，请刷新后重新领取");
      return;
    }
    // 两个入口在同一帧触发时，先同步锁住，避免后一次请求覆盖首次成功回调。
    submitting.current = true;
    mutation.mutate(
      { day: data.day, campaignId: campaign.id },
      {
        // 回调绑定当前账号的组件，退出或切换账号后不再弹窗。
        onSuccess(result) {
          const current = client.getQueryState<DailyClaimStatus>(key);
          if (current?.data?.day === result.day)
            client.setQueryData(
              key,
              { ...current.data, claimed: true },
              { updatedAt: current.dataUpdatedAt },
            );
          if (result.created) setReward(result);
        },
        onError(error) {
          if (isApiError(error) && error.code === "DAILY_CLAIM_UNAVAILABLE") {
            setExpired(dataUpdatedAt);
            toastError("当前活动已结束、暂停或已领完");
          } else if (isApiError(error) && error.code === "DAILY_CLAIM_DATE_CHANGED") {
            setExpired(dataUpdatedAt);
            toastError("领取日期已更新，请重新领取");
          } else toastError(userErrorMessage(error, "暂时无法领取，请稍后重试"));
        },
        onSettled() {
          submitting.current = false;
          // 连接中断时服务端也可能已提交发券。重新核对状态、券列表和可用额度。
          void refetch();
          void refreshBilling("summary");
          void refreshBilling("coupons");
        },
      },
    );
  };
  return (
    <DailyClaim.Provider
      value={{
        campaign,
        claimed: !!data?.claimed,
        pending: mutation.isPending,
        isSubmitting: () => submitting.current,
        claim,
        reward,
        dismiss: () => setReward(null),
        canReturnTomorrow:
          !!data &&
          !!campaign &&
          data.day === reward?.day &&
          Date.parse(campaign.endsAt) > Date.parse(data.resetsAt),
      }}
    >
      {children}
    </DailyClaim.Provider>
  );
}

function Mark({ pending, claimed }: State) {
  if (pending) return <LoaderCircle className={styles.spinner} size={16} aria-hidden />;
  return claimed ? <Check size={16} aria-hidden /> : <Gift size={16} aria-hidden />;
}

/** 沿用宿主生成的返回路径，只把券 ID 用于定位当前账号列表中已经存在的卡片。 */
export function couponViewPath(href: string, couponId?: string) {
  if (!couponId) return href;
  const target = new URL(href, window.location.href);
  target.searchParams.set("couponId", couponId);
  return target.pathname + target.search;
}

export function DailyClaimButton({
  dialog: { Dialog, DialogContent, DialogTitle, DialogDescription },
  isCompact,
  onCouponsPage,
  onCoupons,
  trigger,
}: Pick<InvitationButtonProps, "dialog" | "isCompact"> & {
  onCouponsPage: boolean;
  onCoupons: (couponId: string) => boolean;
  /** 首页可替换按钮外观，领取、禁用状态和成功弹窗仍由此处统一管理。 */
  trigger?: {
    className?: string;
    availableLabel?: string;
    renderContent: (label: string, tokens: number) => ReactNode;
  };
}) {
  const state = useContext(DailyClaim);
  const release = useBackDismiss(
    isCompact && !!state?.reward,
    () => state?.dismiss(),
    "daily-claim",
  );
  if (!state) return null;
  const { campaign, claimed, pending, claim, reward, dismiss, canReturnTomorrow } = state;
  const availableLabel = trigger?.availableLabel ?? "每日领取";
  const label = claimed ? "今日已领取" : pending ? "领取中" : availableLabel;
  return (
    <>
      {campaign && (
        <button
          type="button"
          className={trigger?.className ?? styles.trigger}
          data-daily-claim-trigger
          aria-label={trigger ? undefined : label}
          title={claimed ? label : `${availableLabel} 10 万 Token`}
          disabled={pending || claimed}
          onClick={claim}
        >
          {trigger ? (
            trigger.renderContent(label, campaign.tokens)
          ) : (
            <span className={styles.pill}>
              <Mark {...state} />
              <span className={styles.label}>{label}</span>
            </span>
          )}
        </button>
      )}
      {/* 领到最后一张后入口会消失，成功提示仍须保留。 */}
      {reward && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) dismiss();
          }}
        >
          <DialogContent className={styles.dialog}>
            <div className={styles.prize} aria-hidden>
              <Gift size={42} strokeWidth={1.8} />
            </div>
            <DialogTitle className={styles.title}>领取成功</DialogTitle>
            <strong className={styles.amount}>
              +{reward.tokens.toLocaleString("zh-CN")} <span>Token</span>
            </strong>
            <DialogDescription className={styles.description}>
              算力券已存入你的账户，有效期 {reward.days} 天
              {canReturnTomorrow && <span>明天还可以继续领取</span>}
            </DialogDescription>
            <button
              className={styles.action}
              type="button"
              onClick={() => {
                if (onCouponsPage) release(() => onCoupons(reward.couponId));
                else if (onCoupons(reward.couponId)) release();
                dismiss();
              }}
            >
              <Ticket size={16} aria-hidden />
              查看我的算力券
              <ArrowUpRight size={15} aria-hidden />
            </button>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

export function DailyClaimCard() {
  const state = useContext(DailyClaim);
  if (!state?.campaign) return null;
  const { campaign, claimed, pending, claim } = state;
  return (
    <section aria-label="每日领取" className={styles.card}>
      <div className={styles.icon}>
        <Gift size={21} aria-hidden />
      </div>
      <div className={styles.copy}>
        <h3>每日领取</h3>
        <p>
          每天免费领取 <b>10 万 Token</b>
          <span>领取后 {campaign.days} 天有效</span>
        </p>
      </div>
      <button className={styles.action} type="button" disabled={pending || claimed} onClick={claim}>
        {(pending || claimed) && <Mark {...state} />}
        {claimed ? "今日已领取" : pending ? "领取中" : "立即领取"}
      </button>
    </section>
  );
}

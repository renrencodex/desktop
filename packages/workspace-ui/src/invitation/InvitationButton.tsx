"use client";

import type { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { isApiError, type ApiClient } from "@cloud-machine/api-client";
import type { PlatformApi } from "@cloud-machine/platform-api";
import {
  INVITATION_NETWORK_DAYS,
  INVITATION_NETWORK_LIMIT,
  type InvitationLink,
} from "@cloud-machine/client-contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, Copy, ImagePlus, LoaderCircle, Ticket } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";

import { useBackDismiss } from "../back-dismiss";
import { InvitationPoster } from "./InvitationPoster";
import type { PosterTemplate } from "./invitation-poster";
import styles from "./InvitationButton.module.css";

// 保留各宿主的 Dialog 封装，Desktop 需要在打开弹窗时遮挡原生预览窗口。
export interface InvitationButtonProps {
  accountId: string;
  api: Pick<ApiClient, "invitations">;
  isCompact: boolean;
  dialog: {
    Dialog: ComponentType<BaseDialog.Root.Props>;
    DialogTrigger: ComponentType<BaseDialog.Trigger.Props>;
    DialogContent: ComponentType<BaseDialog.Popup.Props>;
    DialogTitle: ComponentType<BaseDialog.Title.Props>;
    DialogDescription: ComponentType<BaseDialog.Description.Props>;
  };
  desktop?: Pick<PlatformApi, "clipboard" | "exportInvitationPoster">;
  /** 宿主可替换入口按钮，弹窗及活动状态仍由此组件管理。 */
  renderTrigger?: (tokens: number) => ReactElement;
  fallback?: ReactNode;
  onCoupons: () => boolean;
  userErrorMessage: (error: unknown, fallback: string) => string;
  toastError: (message: string) => void;
}

const invitationStatusKey = (accountId: string) =>
  ["registration-invitations", accountId, "status"] as const;

// 状态请求失败时 React Query 会保留上次成功的数据。活动截止不能依赖下次请求成功。
function useInvitationDeadline(endsAt: string | undefined) {
  const end = endsAt ? Date.parse(endsAt) : 0;
  const canShare = useCallback(() => Date.now() < end, [end]);
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!end) return () => {};
      let timer: number | undefined;
      const check = () => {
        window.clearTimeout(timer);
        const remaining = end - Date.now();
        if (remaining > 0) timer = window.setTimeout(check, Math.min(remaining, 60_000));
        notify();
      };
      check();
      // 从后台或系统休眠恢复时，定时器可能还未执行。
      window.addEventListener("focus", check);
      window.addEventListener("pageshow", check);
      document.addEventListener("visibilitychange", check);
      return () => {
        window.clearTimeout(timer);
        window.removeEventListener("focus", check);
        window.removeEventListener("pageshow", check);
        document.removeEventListener("visibilitychange", check);
      };
    },
    [end],
  );
  const active = useSyncExternalStore(subscribe, canShare, () => false);
  return { active, canShare };
}

function GiftMark() {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none">
      <path d="M3 11H21V19.2Q21 21 19 21H5Q3 21 3 19Z" fill="#d64419" />
      <path
        d="M12 8C8 8 5 7.4 5 5.5 5 2 10 3 12 8ZM12 8C16 8 19 7.4 19 5.5 19 2 14 3 12 8Z"
        stroke="#c53b16"
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
      <rect x="1.5" y="8" width="21" height="5" rx="1.5" fill="#ff6937" />
      <path d="M10 8h4v13h-4z" fill="#fff1bb" />
      <path d="M21 0l.9 2.1L24 3l-2.1.9L21 6l-.9-2.1L18 3l2.1-.9Z" fill="#ff7026" />
    </svg>
  );
}

function GiftIllustration() {
  const id = useId();
  return (
    <svg aria-hidden="true" className={styles.gift} viewBox="0 0 168 144" fill="none">
      <defs>
        <linearGradient id={id + "box"} x2=".8" y2="1">
          <stop stopColor="#ff9261" />
          <stop offset="1" stopColor="#f3461b" />
        </linearGradient>
        <linearGradient id={id + "ribbon"} x2=".8" y2=".6">
          <stop stopColor="#fff9ca" />
          <stop offset=".53" stopColor="#ffdd78" />
          <stop offset="1" stopColor="#ffba42" />
        </linearGradient>
        <path
          id={id + "star"}
          d="M0-10C1.8-2 2-2 9 0 2 2 1.8 2 0 10-1.8 2-2 2-9 0-2-2-1.8-2 0-10Z"
        />
      </defs>
      <circle cx="88" cy="78" r="60" fill="#fff9e2" opacity=".55" />
      <ellipse cx="92" cy="130" rx="54" ry="7" fill="#e38127" opacity=".18" />
      <g transform="rotate(8 89 80)">
        <path d="M42 69l59 8v53l-52-8q-7-1-7-8z" fill={`url(#${id}box)`} />
        <path d="M101 77l35-18v48q0 6-5 8l-30 15z" fill="#d64118" />
        <path d="M42 70l59 8 35-16v8l-35 15-59-8z" fill="#ac2e13" opacity=".25" />
        <path d="M63 73l15 2v51l-15-2z" fill={`url(#${id}ribbon)`} />
        <path d="M112 72l11-5v52l-11 6z" fill="#ffa629" />
        <path d="M37 54l38-16 66 8-40 19z" fill="#ff9461" />
        <path d="M37 54l64 9v18l-61-9q-3 0-3-4z" fill="#ff6534" />
        <path d="M101 63l40-17v15q0 3-3 4l-37 16z" fill="#f75322" />
        <path d="M61 57l40-16 16 2-40 16v18l-16-2z" fill={`url(#${id}ribbon)`} />
        <path d="M50 48l13-5 65 9-13 5z" fill="#fff4b1" />
        <path d="M115 57l13-5v17l-13 6z" fill="#ffbb3e" />
        <path d="M90 51C65 53 40 46 52 25 63 8 87 32 90 51Z" fill="#ffa432" />
        <path d="M86 48C66 42 56 30 61 27 68 22 82 39 86 48Z" fill="#d96b1e" />
        <path d="M90 50C66 51 46 35 56 25 65 16 85 32 90 50Z" stroke="#ffdf68" strokeWidth="5" />
        <path d="M91 48C90 32 100 8 116 12 138 18 123 47 91 48Z" fill="#f39b25" />
        <path d="M96 43C101 25 113 14 118 20 124 27 110 40 96 43Z" fill="#ce5e13" />
        <path
          d="M92 47C92 32 104 10 116 15 131 20 119 43 92 47Z"
          stroke="#ffe580"
          strokeWidth="6"
        />
        <rect x="81" y="41" width="19" height="14" rx="6" fill="#fff2a6" />
        <path d="M40 56l61 9" stroke="#ffbc91" strokeWidth="2" strokeLinecap="round" />
      </g>
      <use href={`#${id}star`} transform="translate(22 52) scale(1.15)" fill="#f7a02a" />
      <use href={`#${id}star`} transform="translate(147 22)" fill="#ff8a34" />
      <use href={`#${id}star`} transform="translate(146 108) scale(.84)" fill="#fffcdf" />
      <use href={`#${id}star`} transform="translate(50 99) scale(.64)" fill="#fff8b3" />
      <path
        d="M28 83l-9 6m20-73 5 8m39-14-1 7m65 54 9 3"
        stroke="#fb7550"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function InvitationQr({ url }: { url: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    const canvas = ref.current;
    if (!canvas) return;
    void import("qrcode")
      .then(async ({ toCanvas }) => {
        if (gone) return;
        await toCanvas(canvas, url, { width: 306, margin: 4, errorCorrectionLevel: "M" });
        // 保留高分辨率画布，去掉二维码库设置的固定显示尺寸。
        canvas.style.removeProperty("width");
        canvas.style.removeProperty("height");
      })
      .catch(() => {
        if (!gone) setFailed(true);
      });
    return () => {
      gone = true;
    };
  }, [url]);
  if (failed) return null;
  return (
    <figure className={styles.qr}>
      <canvas ref={ref} role="img" aria-label="邀请注册二维码" />
      <figcaption>扫码注册</figcaption>
    </figure>
  );
}

function ShareDetails({
  link,
  canShare,
  onPoster,
  posterButton,
  desktop,
  toastError,
}: Pick<InvitationButtonProps, "desktop" | "toastError"> & {
  link: InvitationLink;
  canShare: () => boolean;
  onPoster: () => void;
  posterButton: Ref<HTMLButtonElement>;
}) {
  const fallback = link.kind === "personal" && link.domainFallback;
  const input = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    if (!canShare()) return;
    try {
      if (desktop) await desktop.clipboard.writeText(link.shareUrl);
      else await navigator.clipboard.writeText(link.shareUrl);
      setCopied(true);
    } catch {
      input.current?.focus();
      input.current?.select();
      toastError("链接已选中，请手动复制");
    }
  };
  return (
    <>
      <dl className={styles.totals}>
        <div>
          <dt>已成功邀请</dt>
          <dd>
            {link.rewardedCount.toLocaleString("zh-CN")} <span>人</span>
          </dd>
        </div>
        <div>
          <dt>累计获得算力</dt>
          <dd>
            {(link.totalTokens / 10_000).toLocaleString("zh-CN")} <span>万 Token</span>
          </dd>
        </div>
      </dl>
      <div className={styles.linkBox}>
        <label htmlFor="registration-invitation-url">
          {link.kind === "domain" ? "专属推广链接" : fallback ? "普通邀请链接" : "我的邀请链接"}
        </label>
        <div className={styles.linkRow}>
          <input
            ref={input}
            id="registration-invitation-url"
            aria-describedby={fallback ? "registration-invitation-notice" : undefined}
            value={link.shareUrl}
            readOnly
            spellCheck={false}
            autoComplete="off"
            onClick={(e) => e.currentTarget.select()}
          />
          <button type="button" onClick={() => void copy()} aria-live="polite">
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "已复制" : "复制链接"}
          </button>
        </div>
        {fallback && (
          <p id="registration-invitation-notice" className={styles.notice}>
            专属域名注册暂未开放。
            <span>
              此链接仅奖励算力券，<strong>不产生推广分佣</strong>。
            </span>
          </p>
        )}
        <button ref={posterButton} type="button" className={styles.generate} onClick={onPoster}>
          <ImagePlus size={16} /> 生成手机海报
        </button>
      </div>
      <div className={styles.details}>
        <InvitationQr key={link.shareUrl} url={link.shareUrl} />
        <div>
          <h3>活动规则</h3>
          <ul>
            <li>好友通过链接验证邮箱并注册，你就能获券，无需充值。</li>
            <li>券有效期 {link.campaign.days} 天，优先抵扣人人Codex 用量。</li>
            <li>
              同一网络 {INVITATION_NETWORK_DAYS} 天内限奖 {INVITATION_NETWORK_LIMIT} 次，发完即止。
            </li>
            {link.kind === "domain" && <li>专属域名注册保留原有推广分佣。</li>}
          </ul>
        </div>
      </div>
    </>
  );
}

function useInvitationLink(
  api: InvitationButtonProps["api"],
  accountId: string,
  campaignId: string | undefined,
) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["registration-invitations", accountId, "link", campaignId],
    enabled: campaignId !== undefined,
    queryFn: async () => {
      try {
        const link = await api.invitations.link();
        if (link.campaign.id !== campaignId) {
          // 活动已切换，等入口刷新后再按新活动获取链接。
          void queryClient.invalidateQueries({ queryKey: invitationStatusKey(accountId) });
          throw new Error("邀请活动已更新");
        }
        return link;
      } catch (error) {
        // 状态查询与打开弹窗之间可能刚好暂停或发完，立即刷新入口。
        if (isApiError(error) && error.code === "INVITATION_UNAVAILABLE")
          void queryClient.invalidateQueries({ queryKey: invitationStatusKey(accountId) });
        throw error;
      }
    },
    retry: false,
    gcTime: 0,
  });
}

function LinkFeedback({
  details,
  userErrorMessage,
}: Pick<InvitationButtonProps, "userErrorMessage"> & {
  details: ReturnType<typeof useInvitationLink>;
}) {
  if (details.isError)
    return (
      <div className={styles.feedback}>
        <span role="alert">{userErrorMessage(details.error, "获取邀请链接失败，请稍后重试")}</span>
        <button
          type="button"
          className="cm-link"
          disabled={details.isFetching}
          onClick={() => void details.refetch()}
        >
          重新加载
        </button>
      </div>
    );
  return (
    <div role="status" className={styles.feedback}>
      <LoaderCircle className="motion-safe:animate-spin" size={16} />
      正在获取邀请链接…
    </div>
  );
}

type InvitationView =
  | "closed"
  | "details"
  | { accountId: string; campaignId: string; url: string | null; template: PosterTemplate };

export function InvitationButton({
  accountId,
  api,
  dialog,
  desktop,
  isCompact,
  toastError,
  userErrorMessage,
  onCoupons,
  renderTrigger,
  fallback = null,
}: InvitationButtonProps) {
  const { Dialog, DialogTrigger, DialogContent, DialogTitle, DialogDescription } = dialog;
  const [view, setView] = useState<InvitationView>("closed");
  const open = view !== "closed";
  const posterButton = useRef<HTMLButtonElement>(null);
  const { data: status, refetch: refreshStatus } = useQuery({
    queryKey: invitationStatusKey(accountId),
    queryFn: () => api.invitations.status(),
    retry: false,
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const endsAt = status?.campaign?.endsAt;
  const { active, canShare } = useInvitationDeadline(endsAt);
  useEffect(() => {
    // 到期时立即查找接续活动。失败后沿用常规轮询，避免重复请求。
    if (endsAt && !active) void refreshStatus({ cancelRefetch: false });
  }, [active, endsAt, refreshStatus]);
  const campaign = active ? status?.campaign : undefined;
  const details = useInvitationLink(api, accountId, open ? campaign?.id : undefined);
  const link = details.isSuccess ? details.data : undefined;
  const poster =
    typeof view === "object" &&
    view.accountId === accountId &&
    view.campaignId === campaign?.id &&
    link &&
    (view.url === null || view.url === link.shareUrl)
      ? view
      : undefined;
  // 活动暂停、切换账号或链接失效后，即使原条件恢复，也要重新点击生成。
  if (typeof view === "object" && !poster) setView("details");
  const generatePoster = async (template: PosterTemplate) => {
    if (!campaign || !canShare()) return;
    // 推广员可能刚在别处改过域名。切换模板和重试也要先确认最新链接。
    const pending = { accountId, campaignId: campaign.id, url: null, template };
    setView(pending);
    const result = await details.refetch();
    setView((current) => {
      if (current !== pending) return current;
      return result.isSuccess ? { ...pending, url: result.data.shareUrl } : "details";
    });
  };
  const wasPoster = useRef(false);
  useLayoutEffect(() => {
    // 在弹窗处理已移除元素的焦点之前，将焦点交回海报入口。
    if (wasPoster.current && !poster) posterButton.current?.focus();
    wasPoster.current = !!poster;
  }, [poster]);
  const backToDetails = () => setView("details");
  // 两个视图共用一条临时历史记录。手势返回详情时，重新启用详情的返回处理。
  const release = useBackDismiss(
    isCompact && open,
    poster ? backToDetails : () => setView("closed"),
    poster ? "invitation-poster" : "registration-invitation",
  );
  if (!campaign && !open) return fallback;
  return (
    <Dialog
      open={open}
      onOpenChange={(next, event) => {
        if (!next && poster && event.reason === "escape-key") backToDetails();
        else setView(next ? "details" : "closed");
      }}
    >
      {campaign ? (
        <DialogTrigger
          render={
            renderTrigger?.(campaign.tokens) ?? (
              <button
                className={styles.trigger}
                data-invitation-trigger
                type="button"
                aria-label="邀请注册"
                title="邀请注册，得 100 万 Token"
              >
                <span className={styles.pill}>
                  <GiftMark />
                  <span className={styles.label}>邀请注册</span>
                  <span className={styles.badge}>100万</span>
                </span>
              </button>
            )
          }
        />
      ) : (
        fallback
      )}
      <DialogContent className={styles.dialog} data-poster={poster ? "" : undefined}>
        {poster ? (
          <InvitationPoster
            dialog={dialog}
            desktop={desktop}
            canShare={canShare}
            request={poster}
            fallback={link?.kind === "personal" && !!link.domainFallback}
            onGenerate={generatePoster}
            onBack={backToDetails}
          />
        ) : (
          <>
            <DialogTitle className="text-[15px] font-semibold">邀请注册</DialogTitle>
            {campaign ? (
              <>
                <div className={styles.hero}>
                  <div>
                    <p>邀请好友，免费得算力</p>
                    <strong>
                      100<span> 万</span> <small>Token</small>
                    </strong>
                    <DialogDescription className={styles.subtitle}>
                      每成功邀请 1 位好友即可获得
                    </DialogDescription>
                  </div>
                  <GiftIllustration />
                </div>
                {open &&
                  (link ? (
                    <ShareDetails
                      key={link.shareUrl}
                      link={link}
                      canShare={canShare}
                      desktop={desktop}
                      toastError={toastError}
                      posterButton={posterButton}
                      onPoster={() => void generatePoster("game")}
                    />
                  ) : (
                    <LinkFeedback details={details} userErrorMessage={userErrorMessage} />
                  ))}
              </>
            ) : (
              <DialogDescription>
                当前没有可参与的邀请活动，已发放的算力券仍可正常使用。
              </DialogDescription>
            )}
            <button
              className={styles.coupons}
              type="button"
              onClick={() => {
                if (onCoupons()) release();
                setView("closed");
              }}
            >
              <Ticket size={15} />
              查看我的算力券
              <ArrowUpRight size={14} />
            </button>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

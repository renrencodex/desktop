"use client";

import { ModelAppInfo, useModelSummary } from "@cloud-machine/workspace-ui/model-billing";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  CODEX_DEEPSEEK_MIN_CONTRACT_VERSION,
  RRCODEX_APP,
  RRCODEX_MIN_CONTRACT_VERSION,
  DEFAULT_APPLICATION_PANE,
  type ApplicationPane,
  type CliAppId,
} from "@cloud-machine/client-contracts";
import {
  CLI_STORE_CONNECTION_POLL_INTERVAL_MS,
  CLIENT_PERFORMANCE_MEASURES,
  canLaunchCliApp,
  cliStoreInventoryPollInterval,
  closeCliApplication,
  mergeCliCatalog,
  openCliApplication,
  recordWorkspaceNavigation,
  sortInstalledCliApps,
} from "@cloud-machine/workspace-ui";
import { ApplicationPaneSplit } from "@cloud-machine/workspace-ui/application-pane-split";
import { LayoutGrid } from "lucide-react";

import { api } from "../lib/api";
import { useResponsiveViewport } from "../lib/responsive";
import { destroyTerminalSession } from "../lib/terminal-channel";
import { userErrorMessage } from "../lib/user-error";
import { useAuthStore } from "../stores/auth";
import { CliAppIcon } from "./CliAppIcon";
import { DeepSeekKeyControl } from "./DeepSeekKeyControl";
import { MobileTitlebarPortal } from "./MobileTitlebarPortal";
import { Terminal } from "./Terminal";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "./ui/context-menu";

export function ApplicationsWorkbench(props: {
  machineId: string;
  workspaceId: string;
  cwd: string;
  active: boolean;
  applicationTabActive: boolean;
  available: boolean;
  statusPending: boolean;
  keepConnected: boolean;
  pane?: ApplicationPane;
  onChange: (update: ApplicationPane | ((current: ApplicationPane) => ApplicationPane)) => void;
  onShowWorkspace: () => void;
  onShowModelUsage: () => void;
  children: (visible: boolean, applicationsContent: ReactNode | null) => ReactNode;
}) {
  const pane = props.pane ?? DEFAULT_APPLICATION_PANE;
  const [connectionActionsHost, setConnectionActionsHost] = useState<HTMLDivElement | null>(null);
  const closingInstanceIdRef = useRef<string | null>(null);
  const previousConnectionOnlineRef = useRef<boolean | undefined>(undefined);
  const { isCompact, isPhone } = useResponsiveViewport();
  const accountId = useAuthStore((state) => state.user?.id);
  const activeInstance = pane.instances.find((item) => item.id === pane.activeInstanceId);
  const mobileView = pane.compactView;
  const showConversation = !pane.collapsed && Boolean(activeInstance);
  const applicationSurfaceActive =
    props.active &&
    (isCompact ? mobileView === "applications" : props.applicationTabActive || showConversation);
  const inventory = useQuery({
    queryKey: ["cli-store", accountId, props.machineId],
    queryFn: () => api.cliStore.inventory(props.machineId),
    enabled: props.active,
    staleTime: 15_000,
    retry: false,
    refetchInterval: (query) =>
      cliStoreInventoryPollInterval(props.active, query.state.data?.operation),
  });
  const connection = useQuery({
    queryKey: ["machine-connection", accountId, props.machineId],
    queryFn: () => api.machines.connection(props.machineId),
    enabled: props.active,
    staleTime: 15_000,
    retry: false,
    refetchInterval: applicationSurfaceActive ? CLI_STORE_CONNECTION_POLL_INTERVAL_MS : false,
  });
  const catalog = useQuery({
    queryKey: ["cli-store-catalog", accountId],
    queryFn: () => api.cliStore.catalog(),
    enabled: props.active,
    staleTime: 5 * 60_000,
    retry: false,
    refetchInterval: props.active ? 15_000 : false,
  });
  const apps = mergeCliCatalog(catalog.data ?? [], inventory.data?.installations ?? []);
  const installedApps = sortInstalledCliApps(apps, inventory.data?.installations ?? []);
  const model = useModelSummary(
    { api, accountId },
    applicationSurfaceActive && installedApps.some((a) => a.id === RRCODEX_APP),
  );
  const authorized = model.data?.grantedMachineIds.includes(props.machineId) ?? false;
  const grantBusy = useRef(false);
  const [terminalFocusRequest, setTerminalFocusRequest] = useState(0);
  const [closingInstanceId, setClosingInstanceId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connectionOnline = connection.data?.online ?? inventory.data?.online;
  const refetchInventory = inventory.refetch;

  useEffect(() => {
    if (!props.active || !inventory.data || !catalog.data) return;
    recordWorkspaceNavigation(
      `${props.machineId}:${props.workspaceId}`,
      CLIENT_PERFORMANCE_MEASURES.applicationsReady,
    );
  }, [catalog.data, inventory.data, props.active, props.machineId, props.workspaceId]);

  useEffect(() => {
    const reconnected =
      applicationSurfaceActive &&
      previousConnectionOnlineRef.current === false &&
      connectionOnline === true;
    previousConnectionOnlineRef.current = connectionOnline;
    if (reconnected) void refetchInventory();
  }, [applicationSurfaceActive, connectionOnline, refetchInventory]);

  const showCatalog = () => {
    props.onChange((current) => ({
      ...current,
      collapsed: true,
      compactView: "applications",
    }));
  };

  const launch = (appId: CliAppId, fresh = false) => {
    if (
      pane.instances.length >= 16 &&
      (fresh || !pane.instances.some((item) => item.appId === appId && item.mode === "run"))
    ) {
      setError("最多打开 16 个应用实例，请先关闭一个实例");
      return;
    }
    props.onChange((current) => openCliApplication(current, appId, fresh));
    props.onShowWorkspace();
    setTerminalFocusRequest((current) => current + 1);
    setError(null);
  };

  const changeGrant = async (enable: boolean, fresh = false) => {
    if (grantBusy.current) return;
    grantBusy.current = true;
    try {
      await api.model.setGrant(props.machineId, enable);
      const next = await model.refetch();
      if (enable && next.data?.grantedMachineIds.includes(props.machineId))
        launch(RRCODEX_APP, fresh);
    } catch (e) {
      setError(userErrorMessage(e, "更新云电脑授权失败"));
    } finally {
      grantBusy.current = false;
    }
  };
  const openApp = (appId: CliAppId, fresh = false) => {
    if (appId === RRCODEX_APP && !authorized) void changeGrant(true, fresh);
    else launch(appId, fresh);
  };
  const closeInstance = (id: string) => {
    if (closingInstanceIdRef.current) return;
    closingInstanceIdRef.current = id;
    setClosingInstanceId(id);
    setError(null);
    void destroyTerminalSession(props.machineId, {
      workspaceId: props.workspaceId,
      terminalTabId: id,
      paneId: id,
    })
      .then(() => props.onChange((current) => closeCliApplication(current, id)))
      .catch((failure) => setError(userErrorMessage(failure, "关闭应用失败")))
      .finally(() => {
        if (closingInstanceIdRef.current !== id) return;
        closingInstanceIdRef.current = null;
        setClosingInstanceId(null);
      });
  };

  const applicationsCatalog = (
    <section className="h-full overflow-auto p-4" aria-label="应用目录">
      <h2 className="text-sm font-medium">应用</h2>
      <p className="mt-1 text-xs text-zinc-500">
        {isCompact ? "点击卡片打开，长按可新建实例。" : "双击卡片打开，右键可新建实例。"}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          {error}
        </p>
      )}
      {inventory.error && (
        <p role="alert" className="mt-2 text-xs text-red-400">
          应用状态查询失败{" "}
          <button className="cm-button" onClick={() => void inventory.refetch()}>
            重试
          </button>
        </p>
      )}
      {!props.available && !props.statusPending && (
        <p className="mt-2 text-xs text-zinc-500">电脑当前不可用，启动并连接后可以运行应用。</p>
      )}
      {props.available && connectionOnline === false && !connection.isPending && (
        <p className="mt-2 text-xs text-zinc-500">电脑通信暂时中断，恢复连接后可以运行应用。</p>
      )}
      <div
        className="mt-4 grid gap-2.5"
        style={{ gridTemplateColumns: "repeat(auto-fill,minmax(min(100%,250px),1fr))" }}
      >
        {installedApps.map((app) => {
          const deepseek = app.id === "claude" || app.id === "codex-deepseek" ? app.id : null;
          const needsUpgrade =
            (deepseek === "codex-deepseek" &&
              (inventory.data?.agentContractVersion ?? 0) < CODEX_DEEPSEEK_MIN_CONTRACT_VERSION) ||
            (app.id === RRCODEX_APP &&
              (inventory.data?.agentContractVersion ?? 0) < RRCODEX_MIN_CONTRACT_VERSION);
          const enabled =
            !needsUpgrade &&
            (app.id !== RRCODEX_APP || model.data?.enabled) &&
            props.available &&
            connectionOnline === true &&
            inventory.data?.online &&
            canLaunchCliApp(inventory.data, app.id) &&
            !inventory.error;
          return (
            <article
              key={app.id}
              className="relative flex min-h-[76px] min-w-0 flex-col justify-center gap-1 rounded-[var(--cm-card-radius)] border border-[var(--cm-border)] bg-[var(--cm-surface-panel)] py-2.5 pr-3 pl-16 transition-colors has-enabled:hover:border-[var(--muted-foreground)] has-enabled:hover:bg-[var(--cm-surface-hover)]"
            >
              <ContextMenu>
                <ContextMenuTrigger
                  className="min-w-0"
                  onClickCapture={(event) => {
                    if (event.currentTarget.hasAttribute("data-popup-open")) {
                      event.preventDefault();
                      event.stopPropagation();
                    }
                  }}
                >
                  <button
                    type="button"
                    className="block w-full text-left text-[13px] leading-[18px] font-medium text-foreground [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-[var(--cm-card-radius)] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring active:after:bg-[var(--cm-accent-muted)] disabled:cursor-not-allowed disabled:opacity-45"
                    aria-label={`打开 ${app.name}`}
                    disabled={!enabled}
                    onDoubleClick={() => openApp(app.id)}
                    onClick={(event) => {
                      if (isCompact || event.detail === 0) openApp(app.id);
                    }}
                  >
                    <span
                      aria-hidden="true"
                      className="absolute top-1/2 left-3 flex size-10 -translate-y-1/2 items-center justify-center rounded-[10px] bg-[var(--cm-accent-muted)] text-sm font-semibold data-[claude=true]:bg-orange-500/15 data-[claude=true]:text-orange-800 dark:data-[claude=true]:text-orange-300"
                      data-claude={deepseek === "claude" && !app.icon}
                    >
                      {app.icon ? (
                        <CliAppIcon appId={app.id} icon={app.icon} size={26} />
                      ) : deepseek ? (
                        deepseek === "claude" ? (
                          "CC"
                        ) : (
                          "CXD"
                        )
                      ) : (
                        Array.from(app.name)[0]?.toUpperCase()
                      )}
                    </span>
                    <span data-app-name>{app.name}</span>
                  </button>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem disabled={!enabled} onClick={() => openApp(app.id, true)}>
                    新建实例
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
              {needsUpgrade && (
                <span className="text-xs text-zinc-500">请升级电脑通信服务后使用</span>
              )}
              {app.id === RRCODEX_APP && !needsUpgrade && (
                <ModelAppInfo
                  data={model.data}
                  enabled={!!enabled}
                  authorized={authorized}
                  onOpen={() => openApp(app.id)}
                  onRevoke={() => void changeGrant(false)}
                  onDetails={props.onShowModelUsage}
                />
              )}
              {deepseek &&
                !needsUpgrade &&
                props.active &&
                (!isCompact || (mobileView === "applications" && !showConversation)) && (
                  <DeepSeekKeyControl
                    appId={deepseek}
                    key={`${accountId}:${props.machineId}`}
                    machineId={props.machineId}
                    enabled={Boolean(enabled)}
                  />
                )}
            </article>
          );
        })}
      </div>
    </section>
  );

  const conversation = (
    <section className="flex h-full min-h-0 flex-col" aria-label="应用对话面板">
      <div className="cm-application-instance-tabs flex min-h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-zinc-800 px-2 py-1">
        {isCompact && (
          <button
            className="cm-application-catalog-tab cm-icon-button shrink-0"
            aria-label="打开应用目录"
            onClick={showCatalog}
          >
            <LayoutGrid size={14} />
          </button>
        )}
        <div ref={setConnectionActionsHost} className="shrink-0" />
        {pane.instances.map((item, index) => (
          <div
            key={item.id}
            className="cm-application-instance-tab-group flex shrink-0 items-center gap-1"
          >
            <button
              className={`cm-application-instance-tab ${pane.activeInstanceId === item.id ? "cm-button-primary" : "cm-button"}`}
              onClick={() => {
                props.onChange((current) => ({
                  ...current,
                  collapsed: false,
                  compactView: "applications",
                  activeInstanceId: item.id,
                }));
                setTerminalFocusRequest((current) => current + 1);
              }}
            >
              {apps.find((app) => app.id === item.appId)?.name ?? item.appId}
              {` ${index + 1}`}
            </button>
            <button
              className="cm-application-instance-close cm-icon-button"
              aria-label={`关闭应用实例 ${index + 1}`}
              disabled={closingInstanceId !== null}
              onClick={() => closeInstance(item.id)}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="p-2 text-xs text-red-400">
          {error}
        </p>
      )}
      <div className="relative min-h-0 flex-1">
        {pane.instances.map((instance) => (
          <div
            key={instance.id}
            className="absolute inset-0"
            hidden={pane.activeInstanceId !== instance.id}
          >
            <Terminal
              machineId={props.machineId}
              workspaceId={props.workspaceId}
              cwd={props.cwd}
              terminalTabId={instance.id}
              paneId={instance.id}
              launchProfile={{ appId: instance.appId, mode: instance.mode }}
              connectionActionsHost={
                pane.activeInstanceId === instance.id ? connectionActionsHost : null
              }
              active={
                props.active &&
                props.available &&
                showConversation &&
                pane.activeInstanceId === instance.id &&
                (!isCompact || mobileView === "applications")
              }
              keepConnected={props.keepConnected && props.available}
              closing={closingInstanceId === instance.id}
              focusRequest={
                pane.activeInstanceId === instance.id ? terminalFocusRequest : undefined
              }
            />
          </div>
        ))}
      </div>
    </section>
  );

  const applicationViewSwitcher = (
    <div
      className={`cm-application-view-switcher flex shrink-0 gap-2 ${
        isPhone ? "items-center" : "border-b border-zinc-800 p-1"
      }`}
    >
      <button
        className={`cm-application-view-tab ${mobileView === "applications" ? "cm-button-primary" : "cm-button"}`}
        onClick={() => {
          props.onChange((current) => ({ ...current, compactView: "applications" }));
          if (showConversation) setTerminalFocusRequest((current) => current + 1);
        }}
      >
        应用
      </button>
      <button
        className={`cm-application-view-tab ${mobileView === "workspace" ? "cm-button-primary" : "cm-button"}`}
        onClick={() => {
          props.onShowWorkspace();
          props.onChange((current) => ({ ...current, compactView: "workspace" }));
        }}
      >
        工作区
      </button>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {isCompact && !isPhone && applicationViewSwitcher}
      {isPhone && props.active && (
        <MobileTitlebarPortal>{applicationViewSwitcher}</MobileTitlebarPortal>
      )}
      <ApplicationPaneSplit
        active={props.active}
        machineId={props.machineId}
        workspaceId={props.workspaceId}
        pane={pane}
        isCompact={isCompact}
        showConversation={showConversation}
        onChange={props.onChange}
        applications={
          <>
            {isCompact && (
              <div className={`h-full ${showConversation ? "hidden" : "block"}`}>
                {applicationsCatalog}
              </div>
            )}
            <div className={`h-full ${isCompact && !showConversation ? "hidden" : "block"}`}>
              {conversation}
            </div>
          </>
        }
      >
        {props.children(
          !isCompact || mobileView === "workspace",
          isCompact ? null : applicationsCatalog,
        )}
      </ApplicationPaneSplit>
    </div>
  );
}

import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { ProviderId, RuntimeKind } from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Code } from "@astryxdesign/core/Code";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Divider } from "@astryxdesign/core/Divider";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Selector } from "@astryxdesign/core/Selector";
import { StackItem } from "@astryxdesign/core/Stack";
import { TabList, Tab } from "@astryxdesign/core/TabList";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { Cpu, KeyRound, RefreshCw } from "lucide-react";
import { useOfficeStore } from "../../store/office-store.ts";
import {
  disconnectOAuth,
  fetchOAuthStatus,
  startOAuthLogin,
  type OAuthSsoStatus,
} from "../../store/office-transport.ts";
import {
  countRoleModelOverrides,
  PROVIDER_CATALOG,
  PROVIDER_META_BY_ID,
  resolveEffectiveDefaultModel,
  RUNTIME_LABELS,
  type SettingsTab,
} from "../../store/provider-catalog.ts";
import { ModalDialog } from "../../shared/ui/ModalDialog.tsx";
import { ModelCatalogTab } from "./ModelCatalogTab.tsx";

const JCODE_PROVIDERS = Array.from(
  new Set(
    PROVIDER_CATALOG.filter((p) =>
      p.compatibleRuntimes.includes("jcode")
    ).map((p) => p.jcodeAuthKey)
  )
);

const API_KEY_PROVIDERS = PROVIDER_CATALOG.filter(
  (p) => (p.authMode === "api-key" || p.authMode === "oauth") && p.secretKey
);

export interface ProvidersModalProps {
  open: boolean;
  onClose: () => void;
}

const ProvidersModalContent: React.FC<{ onClose: () => void }> = ({
  onClose,
}) => {
  const activeProvider = useOfficeStore((s) => s.snapshot.activeProvider);
  const activeRuntime = useOfficeStore((s) => s.snapshot.activeRuntime);
  const activeModel = useOfficeStore((s) => s.snapshot.activeModel ?? null);
  const catalogDefault = useOfficeStore(
    (s) =>
      s.modelCatalogByProvider[s.snapshot.activeProvider]?.defaultModel ?? null
  );
  const roleOverrideCount = useOfficeStore((s) =>
    countRoleModelOverrides(s.snapshot.roleModels)
  );
  const settingsTab = useOfficeStore((s) => s.settingsTab);
  const setSettingsTab = useOfficeStore((s) => s.setSettingsTab);
  const configuredKeys = useOfficeStore((s) => s.configuredKeys);
  const jcodeAuth = useOfficeStore((s) => s.jcodeAuth);
  const setActiveProvider = useOfficeStore((s) => s.setActiveProvider);
  const fetchSettings = useOfficeStore((s) => s.fetchSettings);
  const saveSecretKey = useOfficeStore((s) => s.saveSecretKey);
  const clearError = useOfficeStore((s) => s.clearError);

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [switchingProvider, setSwitchingProvider] = useState(false);
  const [loadingSettings, setLoadingSettings] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [oauthStatus, setOauthStatus] = useState<OAuthSsoStatus | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);

  const clearFeedback = useCallback(() => {
    setFeedbackError(null);
    setErrorKey(null);
    setFeedbackSuccess(null);
  }, []);

  const handleSuccessFeedback = useCallback((msg: string) => {
    setFeedbackError(null);
    setErrorKey(null);
    setFeedbackSuccess(msg);
  }, []);

  const handleErrorFeedback = useCallback((msg: string) => {
    setFeedbackSuccess(null);
    setFeedbackError(msg);
  }, []);

  useEffect(() => {
    clearFeedback();
    setSavingKey(null);
    setSwitchingProvider(false);
    clearError();

    let cancelled = false;
    setLoadingSettings(true);
    void (async () => {
      try {
        await fetchSettings();
        const sso = await fetchOAuthStatus().catch(() => null);
        if (!cancelled) {
          if (sso) setOauthStatus(sso);
          const apiError = useOfficeStore.getState().lastError;
          if (apiError) {
            setFeedbackError(apiError);
          }
        }
      } finally {
        if (!cancelled) setLoadingSettings(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchSettings, clearError, clearFeedback]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const payload = event.data as
        | { type?: unknown; ok?: unknown; message?: unknown }
        | undefined;
      if (!payload || payload.type !== "agent-office:oauth-complete") return;
      void (async () => {
        await fetchSettings();
        const sso = await fetchOAuthStatus().catch(() => null);
        if (sso) setOauthStatus(sso);
        if (payload.ok) {
          handleSuccessFeedback("Signed in via OAuth SSO successfully.");
        } else {
          handleErrorFeedback(
            typeof payload.message === "string"
              ? payload.message
              : "OAuth SSO sign-in failed."
          );
        }
      })();
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [fetchSettings, handleErrorFeedback, handleSuccessFeedback]);

  const activeMeta = PROVIDER_META_BY_ID[activeProvider];
  const effectiveDefaultModel = resolveEffectiveDefaultModel(
    activeProvider,
    activeModel,
    catalogDefault
  );
  const activeJcodeInfo = jcodeAuth[activeMeta.jcodeAuthKey];
  const isActiveKeySet = activeMeta.secretKey
    ? Boolean(configuredKeys[activeMeta.secretKey])
    : false;
  const isReady =
    activeMeta.authMode === "jcode-oauth"
      ? activeJcodeInfo?.status === "available"
      : activeRuntime === "jcode"
        ? isActiveKeySet || activeJcodeInfo?.status === "available"
        : isActiveKeySet;

  const readyLabel =
    activeMeta.authMode === "jcode-oauth"
      ? isReady
        ? "Ready via jcode OAuth"
        : "Setup Required"
      : activeMeta.authMode === "oauth"
        ? isActiveKeySet
          ? "Ready (OAuth Token)"
          : "OAuth Required"
        : isActiveKeySet
          ? "Ready (Encrypted Key)"
          : activeRuntime === "jcode" && activeJcodeInfo?.status === "available"
            ? "Ready via jcode CLI"
            : "Setup Required";

  const providerOptions = useMemo(
    () =>
      PROVIDER_CATALOG.map((opt) => ({
        value: opt.id,
        label: opt.label,
      })),
    []
  );

  const runtimeOptions = useMemo(() => {
    const list: RuntimeKind[] = activeMeta.compatibleRuntimes.includes(
      activeRuntime
    )
      ? [...activeMeta.compatibleRuntimes]
      : [...activeMeta.compatibleRuntimes, activeRuntime];
    return list.map((rt) => ({
      value: rt,
      label: RUNTIME_LABELS[rt],
    }));
  }, [activeMeta.compatibleRuntimes, activeRuntime]);

  const handleRefreshSettings = async () => {
    setRefreshing(true);
    clearFeedback();
    clearError();
    await fetchSettings();
    setRefreshing(false);
    const apiError = useOfficeStore.getState().lastError;
    if (apiError) {
      setFeedbackError(apiError);
    } else {
      setFeedbackSuccess("Provider status refreshed.");
    }
  };

  const handleProviderChange = async (nextProvider: ProviderId) => {
    setSwitchingProvider(true);
    clearFeedback();
    clearError();
    await setActiveProvider(nextProvider, undefined, null);
    setSwitchingProvider(false);
    const apiError = useOfficeStore.getState().lastError;
    if (apiError) {
      setFeedbackError(apiError);
      return;
    }
    setFeedbackSuccess(
      `Active provider switched to ${PROVIDER_META_BY_ID[nextProvider].shortLabel}.`
    );
  };

  const handleRuntimeChange = async (nextRuntime: RuntimeKind) => {
    setSwitchingProvider(true);
    clearFeedback();
    clearError();
    await setActiveProvider(activeProvider, nextRuntime, activeModel ?? null);
    setSwitchingProvider(false);
    const apiError = useOfficeStore.getState().lastError;
    if (apiError) {
      setFeedbackError(apiError);
      return;
    }
    setFeedbackSuccess(
      `Execution runtime set to ${RUNTIME_LABELS[nextRuntime]}.`
    );
  };

  const handleClearSecret = async (keyName: string) => {
    setSavingKey(keyName);
    clearFeedback();
    clearError();
    await saveSecretKey(keyName, "");
    setSavingKey(null);

    const apiError = useOfficeStore.getState().lastError;
    if (apiError) {
      setErrorKey(keyName);
      setFeedbackError(apiError);
      return;
    }

    setKeyDrafts((prev) => ({
      ...prev,
      [keyName]: "",
    }));
    setFeedbackSuccess(`Cleared ${keyName} (reverted to default).`);
  };

  const handleSaveSecret = async (keyName: string) => {
    const val = (keyDrafts[keyName] ?? "").trim();
    if (!val) {
      setFeedbackSuccess(null);
      setErrorKey(keyName);
      setFeedbackError(`Enter an API key for ${keyName} before saving.`);
      return;
    }

    setSavingKey(keyName);
    clearFeedback();
    clearError();
    await saveSecretKey(keyName, val);
    setSavingKey(null);

    const apiError = useOfficeStore.getState().lastError;
    if (apiError) {
      setErrorKey(keyName);
      setFeedbackError(apiError);
      return;
    }

    setKeyDrafts((prev) => ({
      ...prev,
      [keyName]: "",
    }));
    const sso = await fetchOAuthStatus().catch(() => null);
    if (sso) setOauthStatus(sso);
    setFeedbackSuccess(`Saved ${keyName} (encrypted in SQLite).`);
  };

  const handleOAuthSignIn = async () => {
    setOauthBusy(true);
    clearFeedback();
    clearError();
    try {
      const { authorizeUrl } = await startOAuthLogin();
      const popup = window.open(
        authorizeUrl,
        "agent-office-oauth",
        "width=540,height=680"
      );
      if (!popup) {
        setFeedbackError(
          "Popup was blocked by your browser. Allow popups for this site and retry."
        );
      }
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : String(err));
    } finally {
      setOauthBusy(false);
    }
  };

  const handleOAuthDisconnect = async () => {
    setOauthBusy(true);
    clearFeedback();
    clearError();
    try {
      const next = await disconnectOAuth();
      setOauthStatus(next);
      await fetchSettings();
      setFeedbackSuccess("Disconnected OAuth SSO session.");
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : String(err));
    } finally {
      setOauthBusy(false);
    }
  };

  const otherJcodeProviders = JCODE_PROVIDERS.filter(
    (p) => p !== activeMeta.jcodeAuthKey
  );
  const otherApiKeyProviders = API_KEY_PROVIDERS.filter(
    (item) => item.secretKey !== activeMeta.secretKey
  );

  const tabBar = (
    <div style={{ padding: "var(--spacing-2) var(--spacing-4) 0" }}>
      <TabList
        role="tablist"
        size="sm"
        hasDivider
        value={settingsTab}
        onChange={(val) => {
          clearFeedback();
          setSettingsTab(val as SettingsTab);
        }}
      >
        <Tab
          value="credentials"
          panelId="providers-tabpanel-credentials"
          label="Credentials & Runtime"
          icon={<Icon icon={KeyRound} size="xsm" />}
        />
        <Tab
          value="models"
          panelId="providers-tabpanel-models"
          label="Model Catalog"
          icon={<Icon icon={Cpu} size="xsm" />}
        />
      </TabList>
    </div>
  );

  return (
    <ModalDialog
      open
      width={720}
      title="Providers, Models & Credentials"
      subtitle="Manage the single active provider, local jcode OAuth, and per-role model overrides"
      subheader={tabBar}
      onClose={onClose}
      footer={<Button variant="secondary" label="Done" onClick={onClose} />}
    >
      <VStack gap={4}>
        {feedbackError && !errorKey && (
          <Banner
            status="error"
            title="Configuration error"
            description={feedbackError}
            isDismissable
            onDismiss={clearFeedback}
          />
        )}

        {feedbackSuccess && (
          <Banner
            status="success"
            title={feedbackSuccess}
            isDismissable
            onDismiss={clearFeedback}
          />
        )}

        {settingsTab === "models" ? (
          <ModelCatalogTab
            onSuccess={handleSuccessFeedback}
            onError={handleErrorFeedback}
            clearFeedback={clearFeedback}
          />
        ) : (
          <div id="providers-tabpanel-credentials" role="tabpanel">
            <VStack gap={4}>
              <div className="modal-grid-2">
                <Selector
                  label="Active Provider"
                  width="100%"
                  value={activeProvider}
                  isDisabled={switchingProvider}
                  options={providerOptions}
                  onChange={(val) => void handleProviderChange(val as ProviderId)}
                />

                <Selector
                  label="Execution Runtime"
                  width="100%"
                  value={activeRuntime}
                  isDisabled={switchingProvider}
                  description={
                    activeRuntime === "default-harness"
                      ? "Coding-specialized harness supporting all 8 worker roles across every provider."
                      : activeRuntime === "jcode"
                        ? "jcode enforces its own CLI tool policy outside Agent Office inline approvals."
                        : activeMeta.compatibleRuntimes.length === 1
                          ? activeMeta.authMode === "jcode-oauth"
                            ? "OAuth providers require local jcode runtime."
                            : "Uses Direct AI SDK over HTTPS (no local jcode CLI required)."
                          : undefined
                  }
                  options={runtimeOptions}
                  onChange={(val) => void handleRuntimeChange(val as RuntimeKind)}
                />
              </div>

              {activeRuntime === "jcode" && (
                <Banner
                  status="info"
                  title="External jcode policy boundary"
                  description="jcode executes tools inside its local CLI sandbox rather than triggering Agent Office inline approval dialogs. Switch an API-key provider to ai-sdk for per-command Director approvals."
                />
              )}

              <Card variant="muted" padding={3}>
                <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <Text type="supporting" weight="semibold">
                      Default model
                    </Text>
                    <Code>{effectiveDefaultModel}</Code>
                    {roleOverrideCount > 0 && (
                      <Badge
                        variant="orange"
                        label={`+${roleOverrideCount} role override${
                          roleOverrideCount === 1 ? "" : "s"
                        }`}
                      />
                    )}
                  </HStack>

                  <Button
                    size="sm"
                    variant="secondary"
                    label="Configure in Model Catalog"
                    onClick={() => {
                      clearFeedback();
                      setSettingsTab("models");
                    }}
                  />
                </HStack>
              </Card>

              {loadingSettings && (
                <Banner
                  status="info"
                  title="Checking provider credentials and jcode OAuth status..."
                />
              )}

              <Card padding={4}>
                <VStack gap={3}>
                  <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
                    <HStack gap={2} vAlign="center">
                      <Heading level={3}>{activeMeta.shortLabel}</Heading>
                      <Badge
                        variant={isReady ? "success" : "error"}
                        label={readyLabel}
                      />
                    </HStack>

                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Icon icon={RefreshCw} />}
                      isLoading={refreshing}
                      label={refreshing ? "Refreshing..." : "Refresh Status"}
                      onClick={() => void handleRefreshSettings()}
                    />
                  </HStack>

                  <Text type="supporting">{activeMeta.hint}</Text>

                  <Divider />

                  {activeMeta.authMode === "jcode-oauth" ? (
                    <VStack gap={2}>
                      <HStack gap={2} vAlign="center" hAlign="between">
                        <Text weight="medium">
                          jcode OAuth ({activeMeta.jcodeAuthKey})
                        </Text>
                        <Badge
                          variant={isReady ? "success" : "error"}
                          label={
                            activeJcodeInfo
                              ? `${activeJcodeInfo.status} (${activeJcodeInfo.authKind})`
                              : "CLI status unavailable"
                          }
                        />
                      </HStack>

                      {!isReady && (
                        <Text type="supporting">
                          Run <Code>jcode auth login</Code> in your terminal,
                          then click Refresh Status.
                        </Text>
                      )}
                    </VStack>
                  ) : activeMeta.authMode === "oauth" && activeMeta.secretKey ? (
                    <VStack gap={3}>
                      <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
                        <VStack gap={1}>
                          <Text weight="semibold">OAuth 2.0 PKCE SSO Sign-In</Text>
                          <Text type="supporting">
                            {oauthStatus?.hasRefreshToken
                              ? "Auto-refresh enabled (no manual token renewal needed)."
                              : oauthStatus?.configured
                                ? "Free OAuth SSO configured. Click Sign in to connect."
                                : "Set a free Google OAuth Client ID (no paid billing) or paste a manual token below."}
                          </Text>
                        </VStack>

                        <HStack gap={2} vAlign="center">
                          {isActiveKeySet && (
                            <Button
                              size="sm"
                              variant="secondary"
                              isDisabled={oauthBusy}
                              label="Disconnect"
                              onClick={() => void handleOAuthDisconnect()}
                            />
                          )}
                          <Button
                            variant="primary"
                            isLoading={oauthBusy}
                            isDisabled={!oauthStatus?.configured}
                            label={
                              isActiveKeySet
                                ? "Reconnect SSO"
                                : "Sign in with Google / SSO"
                            }
                            onClick={() => void handleOAuthSignIn()}
                          />
                        </HStack>
                      </HStack>

                      <Collapsible
                        defaultIsOpen={!oauthStatus?.configured}
                        trigger={
                          <Text type="supporting" weight="semibold">
                            Free OAuth SSO Setup (Google Client ID, no paid billing)
                          </Text>
                        }
                      >
                        <VStack gap={2} style={{ paddingTop: "var(--spacing-2)" }}>
                          {oauthStatus?.redirectUri && (
                            <HStack gap={2} vAlign="center" wrap="wrap">
                              <Text type="supporting">Redirect URI:</Text>
                              <Code>{oauthStatus.redirectUri}</Code>
                            </HStack>
                          )}

                          <HStack gap={2} vAlign="end">
                            <StackItem size="fill">
                              <TextInput
                                type="text"
                                width="100%"
                                label="OAuth Client ID (ANTIGRAVITY_OAUTH_CLIENT_ID)"
                                description={
                                  configuredKeys["ANTIGRAVITY_OAUTH_CLIENT_ID"]
                                    ? "Encrypted Client ID saved in SQLite"
                                    : "Free Google Cloud OAuth 2.0 Client ID (Desktop or Web App)"
                                }
                                value={keyDrafts["ANTIGRAVITY_OAUTH_CLIENT_ID"] ?? ""}
                                onChange={(nextVal) =>
                                  setKeyDrafts((prev) => ({
                                    ...prev,
                                    ANTIGRAVITY_OAUTH_CLIENT_ID: nextVal,
                                  }))
                                }
                                placeholder="xxxx.apps.googleusercontent.com"
                              />
                            </StackItem>
                            <Button
                              size="sm"
                              variant="secondary"
                              isLoading={savingKey === "ANTIGRAVITY_OAUTH_CLIENT_ID"}
                              label="Save ID"
                              onClick={() =>
                                void handleSaveSecret("ANTIGRAVITY_OAUTH_CLIENT_ID")
                              }
                            />
                          </HStack>

                          <HStack gap={2} vAlign="end">
                            <StackItem size="fill">
                              <TextInput
                                type="password"
                                width="100%"
                                label="OAuth Client Secret (optional for Web OAuth)"
                                description={
                                  configuredKeys["ANTIGRAVITY_OAUTH_CLIENT_SECRET"]
                                    ? "Encrypted Client Secret saved"
                                    : "Leave empty for PKCE public Desktop OAuth clients"
                                }
                                value={keyDrafts["ANTIGRAVITY_OAUTH_CLIENT_SECRET"] ?? ""}
                                onChange={(nextVal) =>
                                  setKeyDrafts((prev) => ({
                                    ...prev,
                                    ANTIGRAVITY_OAUTH_CLIENT_SECRET: nextVal,
                                  }))
                                }
                                placeholder="GOCSPX-... (optional)"
                              />
                            </StackItem>
                            <Button
                              size="sm"
                              variant="secondary"
                              isLoading={savingKey === "ANTIGRAVITY_OAUTH_CLIENT_SECRET"}
                              label="Save Secret"
                              onClick={() =>
                                void handleSaveSecret("ANTIGRAVITY_OAUTH_CLIENT_SECRET")
                              }
                            />
                          </HStack>
                        </VStack>
                      </Collapsible>

                      <Collapsible
                        defaultIsOpen={false}
                        trigger={
                          <Text type="supporting" weight="semibold">
                            Manual OAuth Access Token (Advanced)
                          </Text>
                        }
                      >
                        <HStack
                          gap={2}
                          vAlign="end"
                          style={{ paddingTop: "var(--spacing-2)" }}
                        >
                          <StackItem size="fill">
                            <TextInput
                              type="password"
                              width="100%"
                              label={activeMeta.secretLabel ?? activeMeta.secretKey}
                              description={
                                isActiveKeySet
                                  ? "Encrypted token stored in local SQLite"
                                  : "Stored encrypted in local SQLite"
                              }
                              value={keyDrafts[activeMeta.secretKey] ?? ""}
                              onChange={(nextVal) =>
                                setKeyDrafts((prev) => ({
                                  ...prev,
                                  [activeMeta.secretKey!]: nextVal,
                                }))
                              }
                              placeholder="Paste OAuth access token..."
                            />
                          </StackItem>
                          <Button
                            size="sm"
                            variant="secondary"
                            isLoading={savingKey === activeMeta.secretKey}
                            label="Save Token"
                            onClick={() =>
                              void handleSaveSecret(activeMeta.secretKey!)
                            }
                          />
                        </HStack>
                      </Collapsible>
                    </VStack>
                  ) : activeMeta.secretKey ? (
                    <VStack gap={3}>
                      <HStack gap={2} vAlign="end">
                        <StackItem size="fill">
                          <TextInput
                            type="password"
                            width="100%"
                            label={activeMeta.secretLabel ?? activeMeta.secretKey}
                            description={
                              isActiveKeySet
                                ? "Encrypted key stored in local SQLite"
                                : "Stored AES-256-GCM encrypted in local SQLite"
                            }
                            value={keyDrafts[activeMeta.secretKey] ?? ""}
                            status={
                              feedbackError && errorKey === activeMeta.secretKey
                                ? { type: "error", message: feedbackError }
                                : undefined
                            }
                            onChange={(nextVal) => {
                              const secretKey = activeMeta.secretKey!;
                              setKeyDrafts((prev) => ({
                                ...prev,
                                [secretKey]: nextVal,
                              }));
                              if (errorKey === secretKey && feedbackError) {
                                setFeedbackError(null);
                                setErrorKey(null);
                              }
                            }}
                            placeholder={
                              activeMeta.authMode === "oauth"
                                ? "Paste OAuth access token..."
                                : "Paste API key..."
                            }
                          />
                        </StackItem>

                        <Button
                          variant="primary"
                          isLoading={savingKey === activeMeta.secretKey}
                          label={
                            savingKey === activeMeta.secretKey
                              ? "Saving..."
                              : "Save Key"
                          }
                          onClick={() =>
                            void handleSaveSecret(activeMeta.secretKey!)
                          }
                        />
                      </HStack>

                      {activeProvider === "claude" && (
                        <HStack gap={2} vAlign="end">
                          <StackItem size="fill">
                            <TextInput
                              type="text"
                              width="100%"
                              label="Custom Claude Base URL (ANTHROPIC_BASE_URL)"
                              description={
                                configuredKeys["ANTHROPIC_BASE_URL"]
                                  ? "Custom HTTPS proxy URL saved (click Reset to revert to api.anthropic.com)"
                                  : "Optional HTTPS endpoint for 3rd-party Claude keys (e.g. https://fableaiapi.com)"
                              }
                              value={keyDrafts["ANTHROPIC_BASE_URL"] ?? ""}
                              status={
                                feedbackError &&
                                errorKey === "ANTHROPIC_BASE_URL"
                                  ? { type: "error", message: feedbackError }
                                  : undefined
                              }
                              onChange={(nextVal) => {
                                setKeyDrafts((prev) => ({
                                  ...prev,
                                  ANTHROPIC_BASE_URL: nextVal,
                                }));
                                if (
                                  errorKey === "ANTHROPIC_BASE_URL" &&
                                  feedbackError
                                ) {
                                  setFeedbackError(null);
                                  setErrorKey(null);
                                }
                              }}
                              placeholder="https://api.anthropic.com/v1 (optional)"
                            />
                          </StackItem>

                          <Button
                            variant="secondary"
                            isLoading={savingKey === "ANTHROPIC_BASE_URL"}
                            label={
                              savingKey === "ANTHROPIC_BASE_URL"
                                ? "Saving..."
                                : "Save URL"
                            }
                            onClick={() =>
                              void handleSaveSecret("ANTHROPIC_BASE_URL")
                            }
                          />

                          {configuredKeys["ANTHROPIC_BASE_URL"] && (
                            <Button
                              variant="secondary"
                              isDisabled={savingKey === "ANTHROPIC_BASE_URL"}
                              label="Reset"
                              onClick={() =>
                                void handleClearSecret("ANTHROPIC_BASE_URL")
                              }
                            />
                          )}
                        </HStack>
                      )}

                      {activeRuntime === "jcode" && (
                        <HStack gap={2} vAlign="center" hAlign="between">
                          <Text type="supporting">
                            jcode CLI ({activeMeta.jcodeAuthKey})
                          </Text>
                          <Badge
                            variant={
                              activeJcodeInfo?.status === "available"
                                ? "success"
                                : "neutral"
                            }
                            label={
                              activeJcodeInfo
                                ? `${activeJcodeInfo.status} (${activeJcodeInfo.authKind})`
                                : "not probed"
                            }
                          />
                        </HStack>
                      )}
                    </VStack>
                  ) : null}
                </VStack>
              </Card>

              <Collapsible
                defaultIsOpen={false}
                trigger={
                  <Text weight="semibold">
                    Other Providers (optional, for switching later)
                  </Text>
                }
              >
                <VStack gap={3} style={{ paddingTop: "var(--spacing-3)" }}>
                  <Card variant="muted" padding={3}>
                    <VStack gap={2}>
                      <Text type="label" weight="semibold">
                        Local jcode Harness Providers
                      </Text>
                      {otherJcodeProviders.map((p) => {
                        const info = jcodeAuth[p];
                        const rowReady = info?.status === "available";
                        return (
                          <HStack key={p} gap={2} vAlign="center" hAlign="between">
                            <Code>{p}</Code>
                            <Text type="supporting">
                              {info
                                ? `${info.status} (${info.authKind})`
                                : "run jcode auth status"}
                            </Text>
                            {rowReady && (
                              <Badge variant="success" label="Available" />
                            )}
                          </HStack>
                        );
                      })}
                    </VStack>
                  </Card>

                  {otherApiKeyProviders.map((item) => {
                    const secretKey = item.secretKey!;
                    const isSet = Boolean(configuredKeys[secretKey]);
                    const hasFieldError = Boolean(
                      feedbackError && errorKey === secretKey
                    );
                    return (
                      <Card key={secretKey} padding={3}>
                        <VStack gap={2}>
                          <HStack gap={2} vAlign="center" hAlign="between">
                            <Text weight="semibold">{item.secretLabel}</Text>
                            <Badge
                              variant={isSet ? "success" : "neutral"}
                              label={isSet ? "Encrypted" : "Not set"}
                            />
                          </HStack>
                          <HStack gap={2} vAlign="end">
                            <StackItem size="fill">
                              <TextInput
                                type="password"
                                width="100%"
                                label={item.secretLabel ?? secretKey}
                                isLabelHidden
                                value={keyDrafts[secretKey] ?? ""}
                                status={
                                  hasFieldError
                                    ? { type: "error", message: feedbackError ?? undefined }
                                    : undefined
                                }
                                onChange={(nextVal) => {
                                  setKeyDrafts((prev) => ({
                                    ...prev,
                                    [secretKey]: nextVal,
                                  }));
                                  if (errorKey === secretKey && feedbackError) {
                                    setFeedbackError(null);
                                    setErrorKey(null);
                                  }
                                }}
                                placeholder="Paste API key (AES-256-GCM encrypted)..."
                              />
                            </StackItem>
                            <Button
                              size="sm"
                              variant="secondary"
                              isLoading={savingKey === secretKey}
                              label={
                                savingKey === secretKey ? "Saving..." : "Save"
                              }
                              onClick={() => void handleSaveSecret(secretKey)}
                            />
                          </HStack>
                        </VStack>
                      </Card>
                    );
                  })}
                </VStack>
              </Collapsible>
            </VStack>
          </div>
        )}
      </VStack>
    </ModalDialog>
  );
};

export const ProvidersModal: React.FC<ProvidersModalProps> = React.memo(
  ({ open, onClose }) => {
    if (!open) return null;
    return <ProvidersModalContent onClose={onClose} />;
  }
);

ProvidersModal.displayName = "ProvidersModal";

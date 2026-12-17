import React, { useCallback, useEffect, useState } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Code } from "@astryxdesign/core/Code";
import { Divider } from "@astryxdesign/core/Divider";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { StackItem } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  ArrowLeft,
  FileText,
  Folder,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import {
  fetchWorkspaceInfo,
  listWorkspaceFiles,
  pickWorkspaceFolder,
  readWorkspaceFile,
  selectWorkspaceFolder,
  setWorkspaceApprovalMode,
  type WorkspaceEntry,
  type WorkspaceFileResponse,
  type WorkspaceInfo,
} from "../../store/office-transport.ts";
import { ModalDialog } from "../../shared/ui/ModalDialog.tsx";

export interface WorkspaceModalProps {
  open: boolean;
  onClose: () => void;
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export const WorkspaceModal: React.FC<WorkspaceModalProps> = ({
  open,
  onClose,
}) => {
  const [info, setInfo] = useState<WorkspaceInfo | null>(null);
  const [pathDraft, setPathDraft] = useState("");
  const [currentDir, setCurrentDir] = useState("");
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [preview, setPreview] = useState<WorkspaceFileResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadFiles = useCallback(async (dir: string) => {
    const res = await listWorkspaceFiles(dir || ".");
    setCurrentDir(res.dir);
    setEntries(res.entries);
  }, []);

  const refreshWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const ws = await fetchWorkspaceInfo();
      setInfo(ws);
      setPathDraft(ws.root);
      await loadFiles("");
      setPreview(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [loadFiles]);

  useEffect(() => {
    if (!open) return;
    void refreshWorkspace();
  }, [open, refreshWorkspace]);

  const handleGrantPath = async () => {
    const trimmed = pathDraft.trim();
    if (!trimmed) {
      setError("Enter a valid folder path before granting access.");
      return;
    }
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const ws = await selectWorkspaceFolder(trimmed, "ask");
      setInfo(ws);
      setPathDraft(ws.root);
      await loadFiles("");
      setPreview(null);
      setSuccess(`Granted local access to ${ws.root} (Ask before edit enabled).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleBrowseNative = async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await pickWorkspaceFolder();
      if (res.cancelled) {
        return;
      }
      setInfo(res.workspace);
      setPathDraft(res.workspace.root);
      await loadFiles("");
      setPreview(null);
      setSuccess(
        `Granted local access to ${res.workspace.root} (Ask before edit enabled).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleModeChange = async (mode: "ask" | "auto") => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const updated = await setWorkspaceApprovalMode(mode);
      setInfo((prev) => (prev ? { ...prev, fileApprovalMode: updated } : prev));
      setSuccess(
        updated === "ask"
          ? "File edits and writes now require Director approval."
          : "File edits inside the granted workspace are auto-allowed."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleOpenEntry = async (entry: WorkspaceEntry) => {
    setError(null);
    try {
      if (entry.kind === "dir") {
        setPreview(null);
        await loadFiles(entry.path);
      } else {
        const fileRes = await readWorkspaceFile(entry.path);
        setPreview(fileRes);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleGoUp = async () => {
    if (!currentDir) return;
    const parts = currentDir.split("/").filter(Boolean);
    parts.pop();
    setPreview(null);
    await loadFiles(parts.join("/") || ".");
  };

  if (!open) return null;

  return (
    <ModalDialog
      open
      width={780}
      title="Local Workspace & File Permissions"
      subtitle="Grant Agent Office access to a local project folder and control file approval gates"
      onClose={onClose}
      footer={<Button variant="secondary" label="Done" onClick={onClose} />}
    >
      <VStack gap={4}>
        {error && (
          <Banner
            status="error"
            title="Workspace error"
            description={error}
            isDismissable
            onDismiss={() => setError(null)}
          />
        )}

        {success && (
          <Banner
            status="success"
            title={success}
            isDismissable
            onDismiss={() => setSuccess(null)}
          />
        )}

        {info && !info.isLocalMode && (
          <Banner
            status="info"
            title="Remote server mode"
            description="Folder selection is restricted when connected to the remote Render backend. Run the local Agent Office server (npm run dev or npm start) on your machine to grant local project access."
          />
        )}

        <Card padding={4}>
          <VStack gap={3}>
            <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
              <HStack gap={2} vAlign="center" wrap="wrap">
                <Icon icon={FolderOpen} size="sm" />
                <Heading level={3}>Active Workspace</Heading>
                {info && (
                  <>
                    <Badge
                      variant={info.isLocalMode ? "success" : "neutral"}
                      label={info.isLocalMode ? "Local Companion" : "Remote"}
                    />
                    <Badge
                      variant="neutral"
                      label={info.isGitRepo ? "Git Repo" : "Folder"}
                    />
                    <Badge
                      variant={
                        info.fileApprovalMode === "ask" ? "orange" : "success"
                      }
                      label={
                        info.fileApprovalMode === "ask"
                          ? "Ask Before Edit"
                          : "Auto-Allow Edits"
                      }
                    />
                  </>
                )}
              </HStack>

              <Button
                size="sm"
                variant="secondary"
                icon={<Icon icon={RefreshCw} />}
                isLoading={loading}
                label="Refresh"
                onClick={() => void refreshWorkspace()}
              />
            </HStack>

            {info && <Code>{info.root}</Code>}

            <HStack gap={2} vAlign="end" wrap="wrap">
              <StackItem size="fill">
                <TextInput
                  type="text"
                  width="100%"
                  label="Project Folder Path"
                  description="All file reads, edits, and agent worktrees stay jailed inside this granted root."
                  value={pathDraft}
                  onChange={setPathDraft}
                  placeholder="C:\\Users\\you\\Desktop\\my-project"
                />
              </StackItem>

              {info?.isLocalMode && (
                <Button
                  variant="secondary"
                  isDisabled={saving}
                  icon={<Icon icon={FolderOpen} />}
                  label="Browse Folder..."
                  onClick={() => void handleBrowseNative()}
                />
              )}

              <Button
                variant="primary"
                isLoading={saving}
                label="Grant Access"
                onClick={() => void handleGrantPath()}
              />
            </HStack>

            <Divider />

            <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
              <HStack gap={2} vAlign="center">
                <Icon icon={ShieldCheck} size="sm" />
                <VStack gap={1}>
                  <Text weight="semibold">Agent File Permission Policy</Text>
                  <Text type="supporting">
                    Prompt Director approval before agents edit or write files.
                  </Text>
                </VStack>
              </HStack>

              <SegmentedControl
                size="sm"
                label="File approval mode"
                value={info?.fileApprovalMode ?? "ask"}
                onChange={(val) =>
                  void handleModeChange(val as "ask" | "auto")
                }
              >
                <SegmentedControlItem value="ask" label="Ask Before Edit" />
                <SegmentedControlItem value="auto" label="Auto-Allow" />
              </SegmentedControl>
            </HStack>
          </VStack>
        </Card>

        <Card variant="muted" padding={3}>
          <VStack gap={2}>
            <HStack gap={2} vAlign="center" hAlign="between">
              <HStack gap={2} vAlign="center">
                {currentDir && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Icon icon={ArrowLeft} />}
                    label="Up"
                    onClick={() => void handleGoUp()}
                  />
                )}
                <Text weight="semibold">
                  Files: /{currentDir || "."}
                </Text>
              </HStack>
              <Text type="supporting">{entries.length} items</Text>
            </HStack>

            <div
              style={{
                maxHeight: 220,
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              {entries.length === 0 ? (
                <Text type="supporting">No files in this directory.</Text>
              ) : (
                entries.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => void handleOpenEntry(entry)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "6px 10px",
                      borderRadius: 6,
                      border: "1px solid var(--color-border-subtle)",
                      background: "var(--color-surface-default)",
                      color: "inherit",
                      cursor: "pointer",
                      textAlign: "left",
                    }}
                  >
                    <HStack gap={2} vAlign="center">
                      <Icon
                        icon={entry.kind === "dir" ? Folder : FileText}
                        size="xsm"
                      />
                      <Text>{entry.name}{entry.kind === "dir" ? "/" : ""}</Text>
                    </HStack>
                    {entry.size !== undefined && (
                      <Text type="supporting">{formatBytes(entry.size)}</Text>
                    )}
                  </button>
                ))
              )}
            </div>

            {preview && (
              <>
                <Divider />
                <VStack gap={1.5}>
                  <HStack gap={2} vAlign="center" hAlign="between">
                    <Code>{preview.path}</Code>
                    <Text type="supporting">
                      {formatBytes(preview.size)}
                      {preview.truncated ? " (truncated preview)" : ""}
                    </Text>
                  </HStack>
                  <pre
                    style={{
                      margin: 0,
                      padding: 10,
                      maxHeight: 200,
                      overflow: "auto",
                      fontSize: 12,
                      borderRadius: 6,
                      background: "var(--color-surface-default)",
                      border: "1px solid var(--color-border-subtle)",
                    }}
                  >
                    {preview.content}
                  </pre>
                </VStack>
              </>
            )}
          </VStack>
        </Card>
      </VStack>
    </ModalDialog>
  );
};

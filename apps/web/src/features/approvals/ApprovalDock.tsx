import React, { useCallback, useMemo } from "react";
import type { AgentRoleId } from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Code } from "@astryxdesign/core/Code";
import { Divider } from "@astryxdesign/core/Divider";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { StackItem } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { ShieldAlert } from "lucide-react";
import { useOfficeStore } from "../../store/office-store.ts";

export interface ApprovalDockProps {
  onInspectRole?: (roleId: AgentRoleId) => void;
}

export const ApprovalDock: React.FC<ApprovalDockProps> = React.memo(
  ({ onInspectRole }) => {
    const approvals = useOfficeStore((s) => s.snapshot.approvals);
    const resolveApproval = useOfficeStore((s) => s.resolveApproval);
    const setSelectedRole = useOfficeStore((s) => s.setSelectedRole);

    const approvalsList = useMemo(() => Object.values(approvals), [approvals]);

    const handleInspect = useCallback(
      (agentId: AgentRoleId) => {
        if (onInspectRole) {
          onInspectRole(agentId);
        } else {
          setSelectedRole(agentId);
        }
      },
      [onInspectRole, setSelectedRole]
    );

    const handleApproveAll = useCallback(() => {
      for (const req of approvalsList) {
        void resolveApproval(req.reqId, true);
      }
    }, [approvalsList, resolveApproval]);

    if (approvalsList.length === 0) return null;

    return (
      <section
        className="hud-surface hud-approval-dock"
        aria-label="Director approval requests"
      >
        <VStack gap={3}>
          <HStack gap={2} vAlign="center" hAlign="between">
            <HStack gap={2} vAlign="center">
              <Icon icon={ShieldAlert} size="sm" color="error" />
              <Heading level={2}>Director Approval Required</Heading>
            </HStack>
            <HStack gap={2} vAlign="center">
              {approvalsList.length > 1 && (
                <Button
                  size="sm"
                  variant="secondary"
                  label={`Approve All (${approvalsList.length})`}
                  onClick={handleApproveAll}
                />
              )}
              <Badge
                variant="error"
                label={`${approvalsList.length} pending`}
              />
            </HStack>
          </HStack>

          {approvalsList.map((req, idx) => (
            <React.Fragment key={req.reqId}>
              {idx > 0 && <Divider />}
              <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
                <StackItem size="fill">
                  <VStack gap={1}>
                    <HStack gap={1.5} vAlign="center" wrap="wrap">
                      <Text weight="semibold">
                        {req.agentId.toUpperCase()}
                      </Text>
                      <Text type="supporting">
                        {req.ticketId} ·{" "}
                        {req.kind === "file_write" ? "File Write" : req.kind}
                      </Text>
                      <Badge
                        variant={req.risk === "high" ? "error" : "warning"}
                        label={`${req.risk.toUpperCase()} RISK`}
                      />
                    </HStack>
                    <Code>{req.action}</Code>
                    <Text type="supporting">{req.reason}</Text>
                  </VStack>
                </StackItem>

                <HStack gap={1.5} vAlign="center">
                  <Button
                    size="sm"
                    variant="ghost"
                    label="Inspect"
                    onClick={() => handleInspect(req.agentId)}
                  />
                  <Button
                    size="sm"
                    variant="destructive"
                    label="Deny"
                    onClick={() => void resolveApproval(req.reqId, false)}
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    label="Approve"
                    onClick={() => void resolveApproval(req.reqId, true)}
                  />
                </HStack>
              </HStack>
            </React.Fragment>
          ))}
        </VStack>
      </section>
    );
  }
);

ApprovalDock.displayName = "ApprovalDock";

import React from "react";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { HStack } from "@astryxdesign/core/HStack";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useOfficeStore } from "../store/office-store.ts";

export const SpendPanel: React.FC = React.memo(() => {
  const totalCostUsd = useOfficeStore((s) => s.snapshot.totalCostUsd);
  const vaultKpis = useOfficeStore((s) => s.vaultStatus?.kpis ?? null);
  const reducedMotion = useOfficeStore((s) => s.reducedMotion);
  const toggleReducedMotion = useOfficeStore((s) => s.toggleReducedMotion);
  const performanceMode = useOfficeStore((s) => s.performanceMode);
  const togglePerformanceMode = useOfficeStore((s) => s.togglePerformanceMode);

  const dailyCap = 15.0;
  const pct = Math.min(100, (totalCostUsd / dailyCap) * 100);

  return (
    <section
      className="hud-drawer-footer"
      aria-label="Spend, motion, and performance"
    >
      <VStack gap={2}>
        <HStack gap={2} vAlign="center" hAlign="between">
          <Text type="supporting" weight="semibold">
            Session Spend
          </Text>
          <Text type="supporting" hasTabularNumbers>
            ${totalCostUsd.toFixed(4)} / ${dailyCap.toFixed(2)}
          </Text>
        </HStack>

        <ProgressBar
          label="Daily spend budget"
          isLabelHidden
          value={pct}
          max={100}
          variant={pct > 85 ? "error" : pct > 60 ? "warning" : "success"}
        />

        <Collapsible
          trigger={
            <Text type="supporting" weight="medium">
              Display & Vault
            </Text>
          }
          defaultIsOpen={false}
        >
          <VStack gap={2}>
            {vaultKpis && vaultKpis.totalRuns > 0 && (
              <HStack gap={2} vAlign="center" hAlign="between">
                <Text type="supporting">
                  QA {vaultKpis.firstPassQaRatePct.toFixed(0)}% · Cache{" "}
                  {vaultKpis.cloudAvgCacheHitPct.toFixed(0)}%
                </Text>
                <Text type="supporting" hasTabularNumbers>
                  {vaultKpis.totalRuns} vault runs
                </Text>
              </HStack>
            )}

            <HStack gap={3} vAlign="center" hAlign="between">
              <Switch
                size="sm"
                label="Reduced motion"
                value={reducedMotion}
                onChange={toggleReducedMotion}
              />
              <Switch
                size="sm"
                label="Low GPU"
                value={performanceMode}
                onChange={togglePerformanceMode}
              />
            </HStack>
          </VStack>
        </Collapsible>
      </VStack>
    </section>
  );
});

SpendPanel.displayName = "SpendPanel";

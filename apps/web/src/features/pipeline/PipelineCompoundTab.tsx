import React from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { BookOpen, Cpu } from "lucide-react";

const LESSON_CATEGORY_OPTIONS = [
  { value: "rule", label: "Guardrail Rule" },
  { value: "workflow", label: "Workflow Pattern" },
  { value: "finops", label: "FinOps / Cache" },
  { value: "security", label: "Security / Trifecta" },
  { value: "eval", label: "QA / Eval" },
];

export interface DeduplicatedLesson {
  key: string;
  category: string;
  lesson: string;
  ticketId?: string;
  runId?: string;
  badgeText: string;
  isLive: boolean;
}

export interface PipelineCompoundTabProps {
  combinedLessons: readonly DeduplicatedLesson[];
  lessonCategory: string;
  onChangeCategory: (category: string) => void;
  lessonText: string;
  onChangeLessonText: (value: string) => void;
  savingLesson: boolean;
  lessonSavedNotice: string | null;
  lessonError: string | null;
  onSubmitLesson: (e: React.FormEvent) => void;
}

export const PipelineCompoundTab: React.FC<PipelineCompoundTabProps> = ({
  combinedLessons,
  lessonCategory,
  onChangeCategory,
  lessonText,
  onChangeLessonText,
  savingLesson,
  lessonSavedNotice,
  lessonError,
  onSubmitLesson,
}) => (
  <div id="pipeline-panel-compound" role="tabpanel">
    <VStack gap={4}>
      <form onSubmit={onSubmitLesson}>
        <Card padding={3}>
          <VStack gap={3}>
            <HStack gap={2} vAlign="center">
              <Icon icon={BookOpen} size="sm" color="accent" />
              <Heading level={3}>
                Log Stage 9 Compound Engineering Lesson
              </Heading>
            </HStack>

            {lessonSavedNotice && (
              <Banner status="success" title={lessonSavedNotice} />
            )}
            {lessonError && <Banner status="error" title={lessonError} />}

            <div className="pipeline-lesson-form-row">
              <div style={{ width: 180, flexShrink: 0 }}>
                <Selector
                  label="Category"
                  size="sm"
                  width="100%"
                  value={lessonCategory}
                  options={LESSON_CATEGORY_OPTIONS}
                  onChange={(val) => onChangeCategory(String(val))}
                />
              </div>
              <div style={{ flex: "1 1 280px" }}>
                <TextInput
                  label="Reusable Lesson / Guardrail"
                  size="sm"
                  width="100%"
                  value={lessonText}
                  onChange={onChangeLessonText}
                  placeholder="e.g. Run FIC compaction before planning to keep context under 40%."
                />
              </div>
              <Button
                size="sm"
                variant="primary"
                type="submit"
                isLoading={savingLesson}
                icon={<Icon icon={Cpu} size="xsm" />}
                label="Record Lesson"
              />
            </div>
          </VStack>
        </Card>
      </form>

      <Divider />

      <VStack gap={2}>
        <Heading level={3}>Session &amp; Vault Lessons</Heading>
        {combinedLessons.length === 0 ? (
          <EmptyState
            isCompact
            icon={<Icon icon={BookOpen} size="md" />}
            title="No compound lessons logged yet"
            description="Completed pipelines automatically record Stage 9 takeaways here and in Obsidian Compound Lessons.md."
          />
        ) : (
          <ul className="hud-list">
            {combinedLessons.map((entry) => (
              <li key={entry.key} className="pipeline-run-row">
                <div className="hud-row-main">
                  <div className="hud-row-head">
                    <HStack gap={1.5} vAlign="center">
                      <Badge
                        variant={entry.isLive ? "orange" : "neutral"}
                        label={entry.category}
                      />
                      {entry.ticketId && (
                        <span className="hud-mono-tag">{entry.ticketId}</span>
                      )}
                      {entry.runId && (
                        <span className="hud-mono-tag">{entry.runId}</span>
                      )}
                    </HStack>
                    <span className="hud-status-quiet">{entry.badgeText}</span>
                  </div>
                  <Text type="body">{entry.lesson}</Text>
                </div>
              </li>
            ))}
          </ul>
        )}
      </VStack>
    </VStack>
  </div>
);

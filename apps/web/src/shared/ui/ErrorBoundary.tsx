import React from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { VStack } from "@astryxdesign/core/VStack";

export interface ErrorBoundaryProps {
  title?: string;
  description?: string;
  onReset?: () => void;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  private handleReset = () => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  render() {
    if (this.state.error) {
      return (
        <div className="error-boundary-fallback" role="alert">
          <VStack gap={3}>
            <Banner
              status="error"
              title={this.props.title ?? "View encountered an error"}
              description={
                this.state.error.message ||
                this.props.description ||
                "Reload this view or restart the local server if the issue persists."
              }
            />
            <Button
              size="sm"
              variant="secondary"
              label="Reload View"
              onClick={this.handleReset}
            />
          </VStack>
        </div>
      );
    }
    return this.props.children;
  }
}

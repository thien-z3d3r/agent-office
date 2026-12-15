export interface OAuthWatcherPort {
  start(onChange: () => void): () => void;
}

export interface OAuthTokenPort {
  hasCredentials(provider: string): boolean;
  triggerLogin?(provider: string): Promise<{ ok: boolean; error?: string }>;
}

"use client";

import React, { createContext, useContext, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { wagmiConfig } from "@/lib/web3";

export interface StageSyncContextValue {
  activeScene: number;
  setActiveScene: (scene: number) => void;
  scrollProgress: number;
  setScrollProgress: (progress: number) => void;
}

const StageSyncContext = createContext<StageSyncContextValue>({
  activeScene: 0,
  setActiveScene: () => undefined,
  scrollProgress: 0,
  setScrollProgress: () => undefined,
});

export function useStageSync() {
  return useContext(StageSyncContext);
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 10_000,
            refetchOnWindowFocus: false,
          },
        },
      })
  );
  const [activeScene, setActiveScene] = useState(0);
  const [scrollProgress, setScrollProgress] = useState(0);

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <StageSyncContext.Provider
          value={{
            activeScene,
            setActiveScene,
            scrollProgress,
            setScrollProgress,
          }}
        >
          {children}
        </StageSyncContext.Provider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

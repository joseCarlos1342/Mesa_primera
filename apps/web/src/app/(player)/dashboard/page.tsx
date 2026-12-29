import { PlayerDashboard } from "@/components/dashboard/PlayerDashboard";
import { getWalletData } from "@/app/actions/wallet";
import { getMyStats } from "@/app/actions/stats";
import { betaEndPanel } from "@/components/player/beta-end";

export default async function PlayerPage() {
  const [walletData, stats] = await Promise.all([getWalletData(), getMyStats().catch(() => null)]);
  if (walletData.betaAccessDenied) {
    const panel = await betaEndPanel();
    if (panel) return panel;
  }

  return (
    <PlayerDashboard
      initialData={'error' in walletData ? null : walletData}
      initialAccessError={walletData.betaAccessDenied ? walletData.error : undefined}
      stats={stats}
    />
  );
}

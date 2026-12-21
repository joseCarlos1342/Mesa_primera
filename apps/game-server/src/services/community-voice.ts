import { randomUUID } from 'node:crypto';
import { AccessToken, TrackSource } from 'livekit-server-sdk';
import { communityId, type PublicMember } from './community-store';
import { clearPreviousVoices, retireVoiceSeat } from './voice-removals';
import { betaVoiceOrigin } from './beta-integrations';

const channel = { roomId: 'community-' + communityId };
const voices = new Map<string, string>();

export async function leaveVoice(userId: string, seat: string) {
  if (voices.get(userId) !== seat) return;
  voices.delete(userId);
  await retireVoiceSeat(channel, userId, seat);
}

export async function enterVoice(userId: string, member: PublicMember, active: () => boolean) {
  const url = betaVoiceOrigin();
  const { LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env;
  if (!url || !key || !secret || voices.has(userId)) return null;
  const seat = 'seat-' + randomUUID();
  voices.set(userId, seat);
  let issued = false;
  try {
    if (await clearPreviousVoices(channel, userId, seat) && active()) {
      const token = new AccessToken(key, secret, {
        identity: seat, name: member.name, metadata: member.key, ttl: '5m',
      });
      token.addGrant({ roomJoin: true, room: channel.roomId, canSubscribe: true,
        canPublish: true, canPublishSources: [TrackSource.MICROPHONE],
        canPublishData: false, canUpdateOwnMetadata: false });
      const jwt = await token.toJwt();
      if (active()) {
        issued = true;
        return { seat, token: jwt, url };
      }
    }
    return null;
  } finally {
    if (!issued && voices.get(userId) === seat) voices.delete(userId);
  }
}

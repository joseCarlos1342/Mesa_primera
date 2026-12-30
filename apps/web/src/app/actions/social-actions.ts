"use server";

import { createClient } from "@/utils/supabase/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";

/**
 * Fetch Leaderboard Data
 */
export async function getLeaderboard(period: string, category: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_leaderboard", {
    p_period: period,
    p_category: category,
  });

  if (error) {
    console.error("Error fetching leaderboard", error);
    return [];
  }
  return data;
}


const SAFE_SEARCH_RE = /^[\p{L}\p{N}_]{3,20}$/u

export async function searchUsers(query: string) {
  if (typeof query !== "string" || !SAFE_SEARCH_RE.test(query)) return [];

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabase.rpc("search_player_aliases", { p_query: query });

  if (error) {
    console.error("Error searching users", error);
    return [];
  }
  return data;
}

/**
 * Fetch all friendships (includes pending requests received/sent and accepted friends)
 */
export async function getFriendships() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { friends: [], pendingIncoming: [], pendingOutgoing: [] };

  const { data, error } = await supabase.rpc("my_player_friendships");

  if (error) {
    console.error("Error fetching friendships", error);
    return { friends: [], pendingIncoming: [], pendingOutgoing: [] };
  }

  type Entry = {
    friendshipId: string;
    profile: { id: string; username: string; avatar_url: string | null; level: number };
  };
  const friends: (Entry & { nickname: string | null })[] = [];
  const pendingIncoming: Entry[] = [];
  const pendingOutgoing: Entry[] = [];

  for (const row of data ?? []) {
    const { id, username, avatar_url, level } = row;
    const entry = { friendshipId: row.friendship_id, profile: { id, username, avatar_url, level } };
    if (row.status === "accepted") {
      friends.push({ ...entry, nickname: row.nickname });
    } else if (row.status === "pending") {
      (row.outgoing ? pendingOutgoing : pendingIncoming).push(entry);
    }
  }

  return { friends, pendingIncoming, pendingOutgoing };
}

/**
 * Send a friend request
 */
export async function sendFriendRequest(friendId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "No autenticado" };
  if (user.id === friendId) return { error: "No puedes amigarte a ti mismo" };

  // Insert friendship. If there's a unique constraint error, they might be already friends.
  const { error } = await supabase.from("friendships").insert({
    user_id: user.id,
    friend_id: friendId,
    status: "pending",
  });

  revalidatePath("/friends");

  // El trigger de friendships crea el aviso y su outbox en la misma transacción.
  return { success: !error };
}

/**
 * Accept a friend request
 */
export async function acceptFriendRequest(friendshipId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "No autenticado" };

  // Only the receiver (friend_id) can accept
  const { error } = await supabase
    .from("friendships")
    .update({ status: "accepted" })
    .eq("id", friendshipId)
    .eq("friend_id", user.id);

  if (error) {
    console.error("Error accepting friend request", error);
    return { error: "Error al aceptar." };
  }

  revalidatePath("/friends");

  // Solo el trigger de transición pending → accepted avisa al solicitante.
  return { success: true };
}

/**
 * Decline/Cancel a friend request, or remove friend
 */
export async function removeFriendship(friendshipId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "No autenticado" };

  // User must be either user_id or friend_id part of this friendship
  const { error } = await supabase
    .from("friendships")
    .delete()
    .eq("id", friendshipId);

  if (error) {
    console.error("Error removing friendship", error);
    return { error: "Error al eliminar." };
  }

  revalidatePath("/friends");
  return { success: true };
}

/**
 * NOTIFICATIONS
 */
async function createNotification(userId: string, type: string, title: string, body: string, data?: any, client?: Awaited<ReturnType<typeof createClient>>) {
  const supabase = client ?? await createClient();
  if (typeof supabase.rpc === 'function') {
    const { error: rpcError } = await supabase.rpc('notify_social_user', {
      p_user_id: userId,
      p_type: type,
    });
    return !rpcError;
  }

  const { error } = await supabase
    .from("notifications")
    .insert({
      user_id: userId,
      type,
      title,
      body,
      data
    });
  if (error) console.error("Error creating notification", error);
  return !error;
}

export async function getNotifications() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from("notifications")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) return [];
  return data;
}

export async function markNotificationAsRead(id: string) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return { success: false };
  const { data, error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", user.id)
    .select("id, read_at");

  if (error || data?.length !== 1 || data[0].id !== id || !data[0].read_at) return { success: false };
  revalidatePath("/");
  return { success: true };
}

export async function deleteNotification(id: string) {
  if (!z.uuid().safeParse(id).success) return { success: false };
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return { success: false };
  const { data, error } = await supabase
    .from("notifications")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id)
    .select("id");

  if (error || !data) return { success: false };
  if (data.length === 0) {
    // Una respuesta perdida puede dejar el reintento sin fila que borrar.
    // Confirmar la ausencia solo dentro del buzón del titular.
    const remaining = await supabase.from("notifications").select("id")
      .eq("id", id).eq("user_id", user.id).limit(1);
    if (remaining.error || remaining.data?.length !== 0) return { success: false };
  } else if (data.length !== 1 || data[0].id !== id) {
    return { success: false };
  }
  revalidatePath("/");
  return { success: true };
}

/**
 * DIRECT MESSAGING
 */
export async function sendDirectMessage(receiverId: string, content: string, expectedSenderId?: string) {
  const trimmed = typeof content === 'string' ? content.trim() : '';
  if (!trimmed) return { error: "El mensaje no puede estar vacío" };
  if (trimmed.length > 1000) return { error: "El mensaje es demasiado largo" };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "No autenticado" };

  if (expectedSenderId !== undefined && expectedSenderId !== user.id) {
    return { error: "La cuenta cambió. Vuelve a abrir el chat.", accountChanged: true };
  }

  const { data, error } = await supabase
    .from("direct_messages")
    .insert({
      sender_id: user.id,
      receiver_id: receiverId,
      content: trimmed
    })
    .select()
    .single();

  if (error) return { error: "Error al enviar mensaje" };

  // Create notification for receiver
  const myName = user.user_metadata?.username || user.email?.split('@')[0] || "Alguien";
  await createNotification(receiverId, 'direct_message', 'Mensaje Nuevo', `${myName}: ${trimmed.substring(0, 50)}${trimmed.length > 50 ? '...' : ''}`, { senderId: user.id });

  return { success: true, message: data };
}

export async function getDirectMessages(otherUserId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from("direct_messages")
    .select("*")
    .or(`and(sender_id.eq.${user.id},receiver_id.eq.${otherUserId}),and(sender_id.eq.${otherUserId},receiver_id.eq.${user.id})`)
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Error fetching DMs", error);
    return [];
  }
  return data;
}

/**
 * Update friend nickname
 */
export async function updateFriendNickname(friendshipId: string, nickname: string) {
  const trimmed = typeof nickname === 'string' ? nickname.trim() : '';
  if (!trimmed || trimmed.length > 30) return { error: "Apodo inválido" };

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "No autenticado" };

  // Check if current user is user_id or friend_id in this row
  const { data: friendship, error: lookupError } = await supabase
    .from("friendships")
    .select("user_id, friend_id")
    .eq("id", friendshipId)
    .single();

  if (lookupError || !friendship || (friendship.user_id !== user.id && friendship.friend_id !== user.id)) {
    return { error: "Amistad no encontrada" };
  }

  const isInitiator = friendship.user_id === user.id;
  const updateData = isInitiator 
    ? { nickname_for_friend: trimmed } 
    : { nickname_for_user: trimmed };

  const { error } = await supabase
    .from("friendships")
    .update(updateData)
    .eq("id", friendshipId)
    .or(`user_id.eq.${user.id},friend_id.eq.${user.id}`); // Security check

  if (error) return { error: "Error al actualizar apodo" };
  
  revalidatePath("/friends");
  return { success: true };
}

/**
 * Invite friend to play
 */
export async function inviteToPlay(friendId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: "No autenticado" };

  // Get current user's profile for the notification
  const { data: profile } = await supabase
    .from("profiles")
    .select("username")
    .eq("id", user.id)
    .single();

  const senderName = profile?.username || "Un amigo";

  // Create a notification for the friend
  const notificationCreated = await createNotification(
    friendId,
    "game_invite",
    "🎮 ¡Invitación a Jugar!",
    `${senderName} te ha invitado a una mesa. ¡Únete ahora!`,
    { senderId: user.id },
    supabase,
  );
  if (!notificationCreated) return { error: "Error al enviar invitación" };
  return { success: true };
}

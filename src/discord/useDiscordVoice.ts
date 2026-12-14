import { useMemo } from "react";

import { previewImageUrl } from "../chat/linkPreview";
import { useServerConnection } from "../connection/ConnectionsProvider";
import { useShell } from "../shell/ShellContext";
import type { Member } from "../connection/types";
import { useServerClients } from "../voice/useServerClients";

/** People in a bridged Discord voice channel, shaped as members so faces and counts include them. */
export function useDiscordVoicePeople(): Member[] {
  const { socket } = useServerConnection();
  const clients = useServerClients(socket);
  const host = useShell().server?.host;
  return useMemo(
    () =>
      Object.values(clients ?? {}).flatMap((c) =>
        c.discord && c.serverUserId && c.voiceChannelId
          ? [{ serverUserId: c.serverUserId, nickname: c.discord.name, voiceChannelId: c.voiceChannelId, status: "online", discordAvatar: host && c.discord.avatarId ? previewImageUrl(host, c.discord.avatarId) : undefined } as Member]
          : [],
      ),
    [clients, host],
  );
}

import type { MlsSource } from "./session";

/** A phone with its own key: says so on every DM, and sends nothing new on MLS unless it was already in. */
export function otherIdentitySource<T extends MlsSource>(base: T, registered: boolean): T {
  const refused = { kind: "refused", reason: "no_own_device" } as const;
  return {
    ...base,
    problems: (conversationId: string) => {
      const problems = base.problems(conversationId);
      return problems.lost ? problems : { ...problems, lost: "other_identity" };
    },
    ...(registered
      ? {}
      : {
          modeFor: async (conversationId: string, peer: string) => {
            const mode = await base.modeFor(conversationId, peer).catch(() => refused);
            return mode.kind === "sealed-v1" ? mode : refused;
          },
          send: () =>
            Promise.reject(Object.assign(new Error("This phone has its own key here. Link it first."), { code: "other_identity" })),
        }),
  };
}

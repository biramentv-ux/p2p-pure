import { describe, expect, it } from "vitest";
import { finishNearbySeal, openInvitation, sealInvitation, startNearbySeal } from "../../src/p2p/nearbySeal";

describe("CPace nearby seal", () => {
  it("opens the invitation only with the same short code", () => {
    const sid = new Uint8Array(16).fill(4);
    const initiator = startNearbySeal("lemon-rocket", "initiator", sid);
    const responder = startNearbySeal("lemon-rocket", "responder", sid);
    const initiatorKey = finishNearbySeal(initiator, responder.msg);
    const responderKey = finishNearbySeal(responder, initiator.msg);
    expect(initiatorKey).toEqual(responderKey);
    const sealed = sealInvitation(initiatorKey, "p2p1:offer");
    expect(sealed).not.toContain("p2p1:offer");
    expect(openInvitation(responderKey, sealed)).toBe("p2p1:offer");

    const other = startNearbySeal("wrong-code", "responder", sid);
    const otherInit = startNearbySeal("lemon-rocket", "initiator", sid);
    const wrong = finishNearbySeal(other, otherInit.msg);
    expect(() => openInvitation(wrong, sealed)).toThrow();
  });
});

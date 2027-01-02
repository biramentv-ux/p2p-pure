import { describe, expect, it } from "vitest";
import { MlsGroup } from "../../src/group/mlsGroup";

describe("MLS group", () => {
  it("adds a member and delivers a message neither epoch key nor plaintext", async () => {
    const created = await MlsGroup.create("group-1", "did:alice");
    const bobKeys = await MlsGroup.keyPackage(created.group.context, "did:bob");
    const added = await created.group.add(bobKeys.keyPackage);
    const bob = await MlsGroup.join(added.welcome, bobKeys, added.tree);
    const wire = await created.group.seal("здравей група");
    expect(wire).not.toContain("здравей");
    expect(await bob.open(wire)).toBe("здравей група");
    const back = await bob.seal("и аз");
    expect(await created.group.open(back)).toBe("и аз");
  });

  it("an existing member applies the commit that adds the next member", async () => {
    const created = await MlsGroup.create("group-3", "did:alice");
    const bobKeys = await MlsGroup.keyPackage(created.group.context, "did:bob");
    const bobAdd = await created.group.add(bobKeys.keyPackage);
    const bob = await MlsGroup.join(bobAdd.welcome, bobKeys, bobAdd.tree);
    const carolKeys = await MlsGroup.keyPackage(created.group.context, "did:carol");
    const carolAdd = await created.group.add(carolKeys.keyPackage);
    expect(await bob.open(carolAdd.commit)).toBeNull();
    const carol = await MlsGroup.join(carolAdd.welcome, carolKeys, carolAdd.tree);
    const wire = await created.group.seal("трима");
    expect(await bob.open(wire)).toBe("трима");
    expect(await carol.open(wire)).toBe("трима");
  });

  it("restores the admin state and still opens a later message", async () => {
    const created = await MlsGroup.create("group-2", "did:alice");
    const bobKeys = await MlsGroup.keyPackage(created.group.context, "did:bob");
    const added = await created.group.add(bobKeys.keyPackage);
    const bob = await MlsGroup.join(added.welcome, bobKeys, added.tree);
    const restored = await MlsGroup.restore(created.group.exportState());
    const wire = await bob.seal("след запис");
    expect(await restored.open(wire)).toBe("след запис");
  });
});

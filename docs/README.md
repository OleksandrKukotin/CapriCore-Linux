# Capri documentation

These guides describe **CapriCore-Linux**, the Linux-only fork of CapriCore. Start
with the [project overview and Linux status](../README.md) and
[installation from source](installation.md). What the removed Windows code did, and
the Linux mechanism planned for each feature, is in
[Windows heritage](../windows-heritage.md).

The upstream Windows docs were removed from this fork. Read them in git history
with `git show ee17bfe:docs/<file>`; the ideas still worth building are in
[legacy ideas](../legacy-ideas.md).

## Guides

| Topic                                  | Guide                                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| Install and run from source            | [Installation](installation.md)                                                        |
| Voices, voice packs and voice training | [Desktop voice](desktop-voice.md)                                                      |
| Initiative                             | [Initiative](initiative.md)                                                            |
| Memory estimates for model choices     | [Memory estimates](performance/memory-estimates.md)                                    |
| Release notes                          | [2.0.0-alpha.1](releases/2.0.0-alpha.1.md), [2.0.0-alpha.2](releases/2.0.0-alpha.2.md) |
| Community acknowledgements             | [Hall of Fame](hall-of-fame.md)                                                        |

## Plans and security

- [Linux roadmap](../ROADMAP.md) and [legacy ideas](../legacy-ideas.md).
- [Security policy](../SECURITY.md) and the
  [2026-11-27 security audit](../security-audit-2026-11-27.md).
- [Contribute through a fork and pull request](../CONTRIBUTING.md).
- [Report a bug](https://github.com/OleksandrKukotin/CapriCore-Linux/issues/new/choose).

## Licensing

[Licensing and asset terms](licensing.md), [character assets](character-assets.md),
[third-party notices](../THIRD_PARTY_NOTICES.md), and
[reviewed dependency backports](security-backports.md). The npm SBOM is in
[audit/npm-sbom.cdx.json](audit/npm-sbom.cdx.json).

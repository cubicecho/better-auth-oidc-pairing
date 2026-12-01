## [1.2.1](https://github.com/cubicecho/better-auth-oidc-pairing/compare/v1.2.0...v1.2.1) (2026-12-01)


### Bug Fixes

* keep an issuer as its document spells it, and refuse a malformed endpoint ([6dd0975](https://github.com/cubicecho/better-auth-oidc-pairing/commit/6dd0975a4e4e111f247dc4182070cdd60a43f12d))
* make a provider's owner nullable in a generated schema ([7731ea3](https://github.com/cubicecho/better-auth-oidc-pairing/commit/7731ea361ab1e2a5442b29fc1528ba5966f99d8a))
* take a session cookie in pieces off the callback too ([38ad134](https://github.com/cubicecho/better-auth-oidc-pairing/commit/38ad13475067dbd9d2c1bda6d4b62bcad3aead47))

# [1.2.0](https://github.com/cubicecho/better-auth-oidc-pairing/compare/v1.1.1...v1.2.0) (2026-12-01)


### Features

* ship agent docs in the package ([c43492e](https://github.com/cubicecho/better-auth-oidc-pairing/commit/c43492e91b03a53685759e927004776aef25625d))

## [1.1.1](https://github.com/cubicecho/better-auth-oidc-pairing/compare/v1.1.0...v1.1.1) (2026-12-01)


### Bug Fixes

* delete a provider's account links with it ([be39213](https://github.com/cubicecho/better-auth-oidc-pairing/commit/be3921373a57d884ff72ce902985303103c5bfd0))
* let only true from canPair pair ([91396d4](https://github.com/cubicecho/better-auth-oidc-pairing/commit/91396d4cc33cb1f2576da455091d593465101252))

# [1.1.0](https://github.com/cubicecho/better-auth-oidc-pairing/compare/v1.0.0...v1.1.0) (2026-11-29)


### Features

* client metadata, pairing hooks, names from preferred_username, and no database read at build ([21f9e9f](https://github.com/cubicecho/better-auth-oidc-pairing/commit/21f9e9f9f32c5c59f1d61e20a94bab5fc0721eab))

# 1.0.0 (2026-11-28)


### Features

* move a registered client to a new redirect URI ([004c92b](https://github.com/cubicecho/better-auth-oidc-pairing/commit/004c92b0a9900a3a290dd2dc4f1b1e1ee0846dd6))
* pair with a provider from a setup URL by Dynamic Client Registration ([dbb0a5e](https://github.com/cubicecho/better-auth-oidc-pairing/commit/dbb0a5e21cf0b5757bfeeb20fb2c72fa21c0fff6))
* pair, list and unpair providers as a better-auth plugin ([ad41821](https://github.com/cubicecho/better-auth-oidc-pairing/commit/ad41821274b75a2b19f3da1b9f06a622fd316857))
* sign in through a paired provider, handing the app a one-time token ([eafbc8d](https://github.com/cubicecho/better-auth-oidc-pairing/commit/eafbc8df119681ae993ab06d4b663a80fc21b4f7))
* take app paths on the request's origin, and expose the paired row ([67cd969](https://github.com/cubicecho/better-auth-oidc-pairing/commit/67cd969a45ce195f4359d1064fa72c7b5531090e))

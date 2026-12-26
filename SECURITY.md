# Security

## Reporting a problem

Please report it in private, with **Report a vulnerability** on the [Security page](https://github.com/nithinpeter/wrongturn/security) of this repository, and not in an issue. Say which version, and how to reproduce it.

This project has one maintainer, so there is no promised response time. You will get an answer, and credit in the release if you want it.

## Which versions get fixes

The latest release of the `wrongturn` package, and the server at the tip of `main`. Older versions do not.

## What to expect of it

- The library runs your eval files and your agent with your permissions. It sends runs only to the server and the reporters you set up.
- The local viewer listens on your machine only.
- The self-hosted server is new. [Self-hosting](docs/guides/self-hosting.mdx) says who can see and do what, and what it does not do.
- Packages are published from GitHub Actions with provenance: `npm audit signatures` checks it.

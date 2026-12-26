# Security

## Reporting a problem

Please report it in private, with **Report a vulnerability** on the [Security page](https://github.com/nithinpeter/wrongturn/security) of this repository, and not in an issue. Say which version, and how to reproduce it.

This project has one maintainer, so there is no promised response time. You will get an answer, and credit in the release if you want it.

## Which versions get fixes

Only the latest release, of both the `wrongturn` package and the server. A fix comes as a new release, and older ones do not get it, so staying safe means staying up to date.

What makes that easier:

- The server and the package have the same version number and are released together.
- You can go from any released server to the latest in one step. It brings the tables up to date when it starts.
- Anything you have to do yourself is in the [changelog](CHANGELOG.md), under the version that needs it.

## What to expect of it

- The library runs your eval files and your agent with your permissions. It sends runs only to the server and the reporters you set up.
- The local viewer listens on your machine only.
- The self-hosted server is new. [Self-hosting](docs/guides/self-hosting.mdx) says who can see and do what, and what it does not do.
- Packages are published from GitHub Actions with provenance: `npm audit signatures` checks it.

# domains/

The thirteen logical business domains. They are ownership boundaries inside the initial modular
monolith, **not** thirteen microservices (Architecture Constitution section 4).

| Directory                  | Domain                        |
| -------------------------- | ----------------------------- |
| `customer-identity/`       | Customer & Identity           |
| `home-intelligence/`       | Home Intelligence             |
| `diagnosis-ai/`            | Diagnosis & AI                |
| `marketplace-supply/`      | Marketplace Supply            |
| `marketplace-fulfillment/` | Marketplace Fulfillment       |
| `service-execution/`       | Service Execution             |
| `commerce/`                | Commerce                      |
| `trust-risk/`              | Trust & Risk                  |
| `engagement/`              | Engagement                    |
| `growth/`                  | Growth & Demand Orchestration |
| `operations/`              | Operations                    |
| `intelligence/`            | Intelligence Platform         |
| `ecosystem/`               | Ecosystem Platform            |

Populated by **FIX-REPO-004** (skeletons, public boundaries, `manifest.yaml`) and enforced by
**FIX-REPO-005** (architecture dependency tests). Nothing in this directory is created by
FIX-REPO-001.

Dependency rules (specification section 6): a domain may import its own internals, another
domain's public interface only, and `platform/` abstractions. A domain never imports another
domain's repository or infrastructure and never writes another domain's tables.

/**
 * Help (docs/ux/information-architecture.md, «Справка»): how the autopilot works, the risks,
 * the fees, the glossary, what is real, the way out without this site, and the program.
 * Every line states what the repository's code and documents state; none promises.
 */
import { type MessageKey, TERM_IDS } from "@ballast/copy";
import { BALLAST_PROGRAM_ADDRESS } from "@ballast/sdk";
import { useI18n } from "@ballast/ui";
import { LIVE } from "../rpc.js";
import { ISSUES, REPOSITORY } from "../shell.js";
import { Title } from "./parts.js";

const RISKS = [
  "disclosure.notGuaranteed",
  "disclosure.venueRisk",
  "disclosure.estimates",
  "disclosure.hedgeDrift",
  "disclosure.upgrades",
] as const satisfies readonly MessageKey[];

/** What the owner risks, said before they create an account and in the help. */
export function Risks() {
  const i18n = useI18n();
  return (
    <ul className="help-lines">
      {RISKS.map((key) => (
        <li key={key}>{i18n.t(key)}</li>
      ))}
    </ul>
  );
}

/** The sections, in the order of the page: the name in the address, the title, the lines. */
const SECTIONS = [
  // What is real comes first: it is what a visitor must know before trusting the rest.
  [
    "real",
    "help.whatIsReal.title",
    [
      "help.whatIsReal.program.body",
      "help.whatIsReal.check.body",
      "help.whatIsReal.model.body",
      "help.whatIsReal.audit.body",
    ],
  ],
  [
    "autopilot",
    "help.howAutopilotWorks.title",
    [
      "help.howAutopilotWorks.watch.body",
      "help.howAutopilotWorks.topUp.body",
      "help.howAutopilotWorks.repay.body",
      "help.howAutopilotWorks.reduce.body",
      "help.howAutopilotWorks.program.body",
      "help.howAutopilotWorks.modes.body",
    ],
  ],
  ["risks", "help.risks.title", RISKS],
  [
    "fees",
    "help.fees.title",
    [
      "help.fees.own.body",
      "help.fees.network.body",
      "help.fees.autopilot.body",
      "help.fees.venues.body",
      "help.fees.rent.body",
    ],
  ],
  [
    "exit",
    "help.closeWithoutUs.title",
    ["help.closeWithoutUs.tool.body", "help.closeWithoutUs.needs.body"],
  ],
  ["program", "help.program.title", ["help.program.pending.body"]],
  ["report", "help.report.title", ["help.report.code.body", "help.report.phrase.body"]],
] as const satisfies readonly (readonly [string, MessageKey, readonly MessageKey[]])[];

/** What the help says instead once the program is live (`VITE_LIVE=1`). */
const LIVE_LINES: Readonly<Partial<Record<MessageKey, MessageKey>>> = {
  "help.whatIsReal.program.body": "help.whatIsReal.program.live.body",
  "help.program.pending.body": "help.program.live.body",
};

const GLOSSARY = "glossary";

export function Help() {
  const i18n = useI18n();
  return (
    <div className="help">
      <Title>{i18n.t("help.title")}</Title>
      <p>{i18n.t("help.lead.body")}</p>
      <nav aria-label={i18n.t("help.contents.label")}>
        <ul className="help-contents">
          {SECTIONS.map(([id, title]) => (
            <li key={id}>
              <a href={`#${id}`}>{i18n.t(title)}</a>
            </li>
          ))}
          <li>
            <a href={`#${GLOSSARY}`}>{i18n.t("help.glossary.title")}</a>
          </li>
        </ul>
      </nav>
      {SECTIONS.map(([id, title, lines]) => (
        <section key={id} id={id} className="help-section">
          <h2>{i18n.t(title)}</h2>
          <ul className="help-lines">
            {lines.map((line) => (
              <li key={line}>{i18n.t(LIVE ? (LIVE_LINES[line] ?? line) : line)}</li>
            ))}
          </ul>
          {LIVE && id === "program" ? (
            // The official address in full: a visitor compares it with what their wallet shows,
            // and sees on Solscan that it is deployed and who may upgrade it.
            <>
              <p className="help-address">{BALLAST_PROGRAM_ADDRESS}</p>
              <p>
                <a
                  href={`https://solscan.io/account/${BALLAST_PROGRAM_ADDRESS}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {i18n.t("help.program.solscan.link")}
                </a>
              </p>
            </>
          ) : null}
          {id === "exit" ? (
            <p>
              <a href={REPOSITORY} rel="noreferrer">
                {i18n.t("footer.code")}
              </a>
            </p>
          ) : id === "report" ? (
            <p>
              <a href={ISSUES} rel="noreferrer">
                {i18n.t("footer.report")}
              </a>
            </p>
          ) : null}
        </section>
      ))}
      <section id={GLOSSARY} className="help-section">
        <h2>{i18n.t("help.glossary.title")}</h2>
        <dl className="help-glossary">
          {TERM_IDS.map((term) => (
            <div key={term}>
              <dt>{i18n.t(`glossary.${term}.term`)}</dt>
              <dd>{i18n.t(`glossary.${term}.definition`)}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

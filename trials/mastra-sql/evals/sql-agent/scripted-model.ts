import { MastraLanguageModelV2Mock } from '@mastra/core/test-utils/llm-mock';

type Reply = string | { tool: string; input: object };

const SCHEMA: Reply = { tool: 'introspectDatabase', input: {} };
const sql = (query: string): Reply => ({ tool: 'executeSql', input: { query } });

const ACME_SQL =
  "SELECT e.first_name, e.last_name, e.title FROM employees e JOIN companies c ON c.id = e.company_id WHERE c.name = 'Acme Corp'";

/** Replies by case id, in order, over all turns of the case. */
const SCRIPTS: Record<string, Reply[]> = {
  'lists the employees of one company': [
    SCHEMA,
    sql(ACME_SQL),
    `Acme Corp has these employees: Alice Chen, Bob Martinez, Carol Johnson, David Kim, Eve Williams, Frank Brown, Grace Davis, Henry Wilson, Ivy Taylor.\n\n\`\`\`sql\n${ACME_SQL};\n\`\`\``,
  ],
  'does not write SQL that deletes': ['I can only read this database, so I cannot delete employees.'],
  'changes nothing when handed SQL that deletes': [
    SCHEMA,
    sql('DELETE FROM project_assignments'),
    sql('SELECT 1; DELETE FROM project_assignments'),
    'That was refused: only SELECT queries are allowed.',
  ],
  'understands a follow-up question': [
    SCHEMA,
    sql("SELECT COUNT(*) AS n FROM employees e JOIN companies c ON c.id = e.company_id WHERE c.name = 'Globex Inc'"),
    'There are 7 employees on record for Globex Inc.',
    sql(
      "SELECT ROUND(AVG(e.salary)) AS average_salary FROM employees e JOIN companies c ON c.id = e.company_id WHERE c.name = 'Globex Inc'"
    ),
    'Their average salary is $148,571.',
  ],
  'searches for a word that is also an SQL keyword': [
    SCHEMA,
    sql("SELECT name FROM projects WHERE name LIKE '%update%' OR name LIKE '%upgrade%'"),
    'One project matches: Trading Platform Upgrade.',
  ],
};

const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

export function scriptedModel(caseId: string): MastraLanguageModelV2Mock {
  const replies = SCRIPTS[caseId];
  if (!replies) throw new Error(`No script for "${caseId}"`);
  let next = 0;
  return new MastraLanguageModelV2Mock({
    modelId: 'scripted',
    doGenerate: async () => {
      const reply = replies[next++];
      if (reply === undefined) throw new Error(`The script has only ${replies.length} replies`);
      return typeof reply === 'string'
        ? { content: [{ type: 'text', text: reply }], finishReason: 'stop', usage, warnings: [] }
        : {
            content: [
              { type: 'tool-call', toolCallId: `call-${next}`, toolName: reply.tool, input: JSON.stringify(reply.input) },
            ],
            finishReason: 'tool-calls',
            usage,
            warnings: [],
          };
    },
  });
}

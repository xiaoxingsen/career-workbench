import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Button } from '@/components/ui/button';

interface Finding {
  field: string;
  problem: string;
  expected?: string;
  sectionId?: string;
}

interface CheckResult {
  format: string;
  ok: boolean;
  findings: Finding[];
  radicals: number;
}

/**
 * Reads the produced files back and compares them with what was frozen.
 *
 * The recruiter only ever sees the file, so a contact detail or a sentence that
 * did not make it into the file is invisible until someone opens it. This shows
 * exactly which field is off and which section to go back to.
 */
export function FileCheckPanel({ finalId, resumeId }: { finalId: string; resumeId: string }) {
  const params = useParams<{ locale?: string }>();
  const locale = typeof params?.locale === 'string' && params.locale ? params.locale : 'zh';
  const [state, setState] = useState<{ loading: boolean; results?: CheckResult[]; error?: string }>({ loading: false });

  const run = async () => {
    setState({ loading: true });
    try {
      const response = await fetch(`/api/career/finals/${finalId}/check`);
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error ?? '检查失败');
      setState({ loading: false, results: body.checks ?? [] });
    } catch (error) {
      setState({ loading: false, error: error instanceof Error ? error.message : '检查失败' });
    }
  };

  return (
    <div className="w-full">
      <Button variant="outline" size="xs" onClick={() => void run()} disabled={state.loading}>
        {state.loading ? '检查中…' : '文件检查'}
      </Button>
      {state.error ? <p className="mt-1 text-xs text-red-600">{state.error}</p> : null}
      {state.results ? (
        <div className="mt-2 space-y-2 rounded-md border border-zinc-200 p-2 text-xs dark:border-zinc-800">
          {state.results.map((result) => (
            <div key={result.format}>
              <p className={result.ok && result.radicals === 0 ? 'text-emerald-600' : 'text-amber-700'}>
                {result.format.toUpperCase()}：
                {result.ok && result.radicals === 0 ? '与定稿一致' : `${result.findings.length} 处需要处理`}
                {result.radicals > 0 ? `，${result.radicals} 个字无法被搜索` : ''}
              </p>
              {result.findings.map((finding, index) => (
                <p key={index} className="text-zinc-600 dark:text-zinc-400">
                  {finding.field}：{finding.problem}
                  {finding.expected ? `（应为「${finding.expected.slice(0, 24)}」）` : ''}
                  {finding.sectionId ? (
                    <Link
                      className="ml-1 underline underline-offset-2"
                      href={`/${locale}/editor/${resumeId}?focus=${encodeURIComponent(finding.sectionId)}`}
                    >
                      去改这一节
                    </Link>
                  ) : null}
                </p>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

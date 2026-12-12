"use client";

import { useState } from "react";
import { IconRefresh } from "@/components/icons";
import { saFetch } from "./api";
import { useMe } from "./Shell";
import { Card, Badge, SkeletonRows, Empty, ErrorState, ConfirmDialog, useLoad, useToast } from "./ui";
import { fmtDateTime, fmtRelative } from "./format";

interface Session {
  id: string;
  adminId: string;
  adminName: string;
  adminEmail: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

export function SessionsTable({ mineOnly = false }: { mineOnly?: boolean }) {
  const { can, me } = useMe();
  const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => saFetch<{ items: Session[] }>("/api/superadmin/security/sessions"), []);
  const [ending, setEnding] = useState<Session | null>(null);
  const rows = (data?.items ?? []).filter((s) => !mineOnly || s.adminId === me.id);
  return (
    <Card title={mineOnly ? "Your sessions" : "Active sessions"} description="Signed in and not idle past the policy's limit." flush actions={<button type="button" className="paIconBtn" onClick={reload} aria-label="Refresh"><IconRefresh /></button>}>
      <div className="paTableWrap">
        <table className="paTable">
          <thead>
            <tr>
              {!mineOnly && <th>Administrator</th>}
              <th>Device</th>
              <th>IP address</th>
              <th>Signed in</th>
              <th>Last active</th>
              <th>Ends by</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          {loading && !data ? (
            <SkeletonRows rows={3} cols={mineOnly ? 6 : 7} />
          ) : (
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  {!mineOnly && (
                    <td>
                      <div className="paCellTitle">{s.adminName}</div>
                      <div className="paCellSub">{s.adminEmail}</div>
                    </td>
                  )}
                  <td className="paCellSub paTruncate" style={{ maxWidth: 280 }} title={s.userAgent ?? undefined}>
                    {s.current && <Badge kind="info" plain>This device</Badge>} {s.userAgent ?? "—"}
                  </td>
                  <td className="paMono">{s.ip ?? "—"}</td>
                  <td>{fmtDateTime(s.createdAt)}</td>
                  <td>{fmtRelative(s.lastSeenAt)}</td>
                  <td>{fmtDateTime(s.expiresAt)}</td>
                  <td className="r">
                    {!s.current && (s.adminId === me.id || can("security.manage")) && (
                      <button type="button" className="paBtn paBtnSm" onClick={() => setEnding(s)}>
                        End
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          )}
        </table>
      </div>
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && rows.length === 0 && <Empty title="No active sessions" />}
      {ending && (
        <ConfirmDialog
          title="End this session?"
          description={`${ending.adminId === me.id ? "That device" : ending.adminName} is signed out on its next request.`}
          confirmLabel="End session"
          danger
          onConfirm={async () => {
            await saFetch(`/api/superadmin/security/sessions/${ending.id}`, { method: "DELETE" });
            toast.success("Session ended.");
            reload();
          }}
          onClose={() => setEnding(null)}
        />
      )}
    </Card>
  );
}

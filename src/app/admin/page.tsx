import { getUserRoles } from "@/lib/db";
import { countUsableAdmins } from "@/lib/admin-roster";
import { getStats, listUsers } from "@/lib/auth-client";
import { getMediaStats } from "@/lib/media-client";
import { logServerFailure } from "@/lib/observability";
import { Header } from "@/components/header";

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}

export default async function AdminDashboardPage() {
  // Auth data is required; media stats are optional and bounded in the client,
  // so a slow or unavailable media service cannot block or fail the dashboard.
  const [authData, mediaResults] = await Promise.all([
    Promise.all([getStats(), listUsers(5), countUsableAdmins()]),
    Promise.allSettled([getMediaStats()]),
  ]);
  const [stats, recentUsers, admins] = authData;
  const roles = getUserRoles(recentUsers.items.map((user) => user.sub));
  const [mediaResult] = mediaResults;
  if (mediaResult?.status === "rejected") {
    logServerFailure("dashboard media stats", mediaResult.reason);
  }
  const mediaStats = mediaResult?.status === "fulfilled" ? mediaResult.value : null;
  const totalUsers = stats.users.total;

  return (
    <>
      <Header title="Dashboard" description="Overview of your application." />
      <div className="stats">
        <div className="stat-card">
          <div className="value">{totalUsers}</div>
          <div className="label">Total Users</div>
        </div>
        <div className="stat-card">
          <div className="value">{admins}</div>
          <div className="label">Usable Admins</div>
        </div>
        <div className="stat-card">
          <div className="value">{recentUsers.items.length}</div>
          <div className="label">Recent Users</div>
        </div>
      </div>

      <h2 style={{ fontSize: "1rem", fontWeight: 600, margin: "1.5rem 0 0.75rem" }}>Media Service</h2>
      <div className="stats">
        <div className="stat-card" title="storage.media: assets kept live by a reference">
          <div className="value">{mediaStats ? mediaStats.storage.media : "—"}</div>
          <div className="label">Referenced Media</div>
        </div>
        <div className="stat-card" title="storage.assets: all asset rows, referenced or not">
          <div className="value">{mediaStats ? mediaStats.storage.assets : "—"}</div>
          <div className="label">Total Assets</div>
        </div>
        <div className="stat-card">
          <div className="value">{mediaStats ? formatBytes(mediaStats.storage.bytes) : "—"}</div>
          <div className="label">Storage Used</div>
        </div>
        <div className="stat-card">
          <div className="value">{mediaStats ? mediaStats.references : "—"}</div>
          <div className="label">References</div>
        </div>
      </div>

      <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem" }}>Recent Users</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Username</th>
              <th>Name</th>
              <th>Role</th>
              <th>Joined</th>
            </tr>
          </thead>
          <tbody>
            {recentUsers.items.map((u) => {
              const role = roles[u.sub] ?? "guest";
              return (
                <tr key={u.sub}>
                  <td data-label="Username">{u.username}</td>
                  <td data-label="Name">{u.name}</td>
                  <td data-label="Role"><span className={`badge badge-${role}`}>{role}</span></td>
                  <td data-label="Joined">{new Date(u.createdAt).toLocaleDateString()}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

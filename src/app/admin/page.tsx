import { getAllUserRoles } from "@/lib/db";
import { countUsableAdmins } from "@/lib/admin-roster";
import { getStats, listUsers } from "@/lib/auth-client";
import { Header } from "@/components/header";

export default async function AdminDashboardPage() {
  const roles = getAllUserRoles();
  const [stats, recentUsers, admins] = await Promise.all([
    getStats(),
    listUsers(5),
    countUsableAdmins(),
  ]);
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

      <h2 style={{ fontSize: "1rem", fontWeight: 600, marginBottom: "0.75rem" }}>Recent Users</h2>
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
                <td>{u.username}</td>
                <td>{u.name}</td>
                <td><span className={`badge badge-${role}`}>{role}</span></td>
                <td>{new Date(u.createdAt).toLocaleDateString()}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

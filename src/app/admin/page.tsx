import { countAdmins, countUsers, listRecentUsers } from "@/lib/db";
import { Header } from "@/components/header";

export default function AdminDashboardPage() {
  const totalUsers = countUsers();
  const admins = countAdmins();
  const recentUsers = listRecentUsers(5);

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
          <div className="label">Admins</div>
        </div>
        <div className="stat-card">
          <div className="value">{recentUsers.length}</div>
          <div className="label">Recent Signups</div>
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
          {recentUsers.map((u) => (
            <tr key={u.id}>
              <td>{u.username}</td>
              <td>{u.name}</td>
              <td><span className={`badge badge-${u.role}`}>{u.role}</span></td>
              <td>{new Date(u.createdAt).toLocaleDateString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

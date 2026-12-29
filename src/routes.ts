// Route table metadata shared by the router and shell.
export type AppLayout = "site" | "admin" | "messages";

declare module "vue-router" {
  interface RouteMeta {
    title: string;
    robotsNoIndex?: boolean;
    requiresAdmin?: boolean;
    layout?: AppLayout;
  }
}

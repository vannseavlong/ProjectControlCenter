import type { LucideIcon } from "lucide-react";
import { Gauge, Briefcase, Server, Globe, Users, Mic, Download, Settings } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Dashboard", icon: Gauge },
  { href: "/portfolio", label: "Portfolio", icon: Briefcase },
  { href: "/backend", label: "Backend Services", icon: Server },
  { href: "/frontend", label: "Frontend Sites", icon: Globe },
  { href: "/agents", label: "Agent Staff", icon: Users },
  { href: "/voice", label: "Voice Console", icon: Mic },
  { href: "/download", label: "Download", icon: Download },
  { href: "/settings", label: "Settings", icon: Settings },
];

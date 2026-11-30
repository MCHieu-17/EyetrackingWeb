"use client";

import { useState } from "react";
import Link from "next/link";
import { RiCloseLine, RiMenuLine } from "@remixicon/react";
import { BrandLogo } from "@/components/ui/brand-logo";
import { Arrow } from "./landing-arrow";

type MenuItem = readonly [label: string, href: string];

export function LandingHeader({ menuItems }: { menuItems: readonly MenuItem[] }) {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <header className="ge-header">
      <div className="ge-container ge-nav">
        <Link className="ge-logo" href="/" aria-label="Eyetracking - Trang chủ">
          <BrandLogo className="h-10" />
        </Link>
        <nav className="ge-navlinks" aria-label="Điều hướng chính">
          {menuItems.map(([label, href]) => (
            <a href={href} key={href}>
              {label}
            </a>
          ))}
        </nav>
        <div className="ge-nav-actions">
          <Link href="/account/login" className="ge-login">
            Đăng nhập
          </Link>
          <Link className="ge-btn ge-btn-dark ge-btn-sm" href="/account/register">
            Tạo tài khoản <Arrow />
          </Link>
          <button
            type="button"
            className="ge-menu"
            onClick={() => setMobileOpen((open) => !open)}
            aria-expanded={mobileOpen}
            aria-label={mobileOpen ? "Đóng menu" : "Mở menu"}
          >
            {mobileOpen ? <RiCloseLine size={23} /> : <RiMenuLine size={23} />}
          </button>
        </div>
      </div>
      {mobileOpen && (
        <nav className="ge-mobile-panel" aria-label="Menu di động">
          {menuItems.map(([label, href]) => (
            <a href={href} key={href} onClick={() => setMobileOpen(false)}>
              {label}
            </a>
          ))}
          <Link href="/account/login">Đăng nhập</Link>
          <Link className="ge-btn ge-btn-dark" href="/account/register">
            Tạo tài khoản <Arrow />
          </Link>
        </nav>
      )}
    </header>
  );
}

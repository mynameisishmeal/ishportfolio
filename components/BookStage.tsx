'use client';

import React, { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useStore } from '@/context/StoreContext';
import HeroSection from './HeroSection';
import ProjectsSection from './ProjectsSection';
import ShopSection from './ShopSection';
import HostSection from './HostSection';
import AboutSection from './AboutSection';
import ContactSection from './ContactSection';
import Footer from './Footer';

export const BOOK_PAGES = [
  { id: 'home', num: '01', label: 'Home' },
  { id: 'projects', num: '02', label: 'Projects' },
  { id: 'shop', num: '03', label: 'Shop' },
  { id: 'host', num: '04', label: 'Host' },
  { id: 'about', num: '05', label: 'About' },
  { id: 'contact', num: '06', label: 'Contact' },
] as const;

const EDITORIAL_EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export default function BookStage() {
  const { currentPage } = useStore();
  const prefersReduced = useReducedMotion();

  // Scroll smoothly to top on tab/page switch with native browser scrolling
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: prefersReduced ? 'auto' : 'smooth' });
  }, [currentPage, prefersReduced]);

  const renderPageContent = (index: number) => {
    switch (index) {
      case 0:
        return <HeroSection />;
      case 1:
        return <ProjectsSection />;
      case 2:
        return <ShopSection />;
      case 3:
        return <HostSection />;
      case 4:
        return <AboutSection />;
      case 5:
        return <ContactSection />;
      default:
        return <HeroSection />;
    }
  };

  return (
    <div className="studio-grid-bg flex flex-1 flex-col">
      <main className="flex-1 pt-20 pb-12 sm:pt-24 sm:pb-16">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={BOOK_PAGES[currentPage]?.id || 'home'}
            initial={prefersReduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
            animate={prefersReduced ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={prefersReduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
            transition={{ duration: prefersReduced ? 0.12 : 0.24, ease: EDITORIAL_EASE }}
          >
            {renderPageContent(currentPage)}
          </motion.div>
        </AnimatePresence>
      </main>
      <Footer />
    </div>
  );
}

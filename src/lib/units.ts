/**
 * Unit names for certificates. lesson.unit stores only the code ('1.1'); the names come from the
 * lesson content files (Learning_Content/Lesson_Content/D*_Content.json). Arabic names: please review.
 */
export const UNIT_TITLES: Record<string, { en: string; ar: string | null }> = {
  "1.1": { en: "Devices and Components", ar: "الأجهزة والمكوّنات" },
  "1.2": { en: "Hardware and Performance", ar: "العتاد والأداء" },
  "1.3": { en: "Build, Choose, and Check", ar: "التجميع والاختيار والفحص" },
  "2.1": { en: "The OS and Your Files", ar: null },
  "2.2": { en: "Installing and Configuring Software", ar: null },
  "2.3": { en: "Everyday and Cloud Applications", ar: null },
  "3.1": { en: "How Devices Connect", ar: null },
  "3.2": { en: "Using and Understanding the Web", ar: null },
  "3.3": { en: "Fixing Connection Problems", ar: null },
  "4.1": { en: "Protecting Your Accounts", ar: null },
  "4.2": { en: "Recognizing Threats", ar: null },
  "4.3": { en: "Privacy and Your Digital Footprint", ar: null },
  "5.1": { en: "What AI Is", ar: null },
  "5.2": { en: "Using AI Responsibly", ar: null },
  "5.3": { en: "Evaluating AI and Online Content", ar: null },
};

export const unitTitle = (unit: string) => UNIT_TITLES[unit] ?? { en: `Unit ${unit}`, ar: `الوحدة ${unit}` };

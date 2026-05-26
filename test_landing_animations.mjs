import { chromium } from 'playwright';

const BASE = 'http://localhost:5174';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  page.on('console', msg => { if (msg.type() === 'error') console.log('ERR:', msg.text()); });

  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);

  // Check nav links
  const campanhasLink = await page.$('a[href="#campanhas"]');
  console.log('Nav Campanhas:', campanhasLink ? 'FOUND' : 'MISSING');
  const pipelineLink = await page.$('a[href="#pipeline"]');
  console.log('Nav Pipeline:', pipelineLink ? 'FOUND' : 'MISSING');

  // Scroll to CampaignAnimation section
  await page.evaluate(() => document.querySelector('#campanhas')?.scrollIntoView());
  await page.waitForTimeout(1500);
  const campaignSection = await page.$('#campanhas');
  console.log('CampaignAnimation section:', campaignSection ? 'FOUND' : 'MISSING');

  // Check tab buttons
  const whatsappTab = await page.$('button:has-text("WhatsApp")');
  const emailTab = await page.$('button:has-text("E-mail")');
  console.log('WA tab:', whatsappTab ? 'FOUND' : 'MISSING');
  console.log('Email tab:', emailTab ? 'FOUND' : 'MISSING');

  // Take screenshot of campaign section
  await page.screenshot({ path: '/tmp/campaign_section.png', fullPage: false, clip: { x: 0, y: 0, width: 1440, height: 900 } });
  console.log('Screenshot: /tmp/campaign_section.png');

  // Scroll to KanbanDemo section
  await page.evaluate(() => document.querySelector('#pipeline')?.scrollIntoView());
  await page.waitForTimeout(2000); // wait for auto-move toast (5s total but just check structure)
  const pipelineSection = await page.$('#pipeline');
  console.log('KanbanDemo section:', pipelineSection ? 'FOUND' : 'MISSING');

  // Check kanban columns
  const columns = await page.$$('[data-column-id], .flex-1.min-w-0');
  console.log('Elements found in pipeline area');

  // Check cards are rendered
  const cards = await page.$$('[style*="border-left"]');
  console.log('Cards with left border:', cards.length);

  await page.screenshot({ path: '/tmp/kanban_section.png', fullPage: false });
  console.log('Screenshot: /tmp/kanban_section.png');

  await browser.close();
  console.log('DONE');
})();

// Background script - handles extension icon clicks and job tracking

// ── ApplyPal queue sync ──
// When configured (popup → ApplyPal Sync), every tracked job is also queued on
// the ApplyPal dashboard, carrying the full JD captured from the LinkedIn DOM.
// The server runs the F-1 visa check and the job lands in "Needs review" with
// salary/years/stack insights — no scraping infrastructure needed.
const APPLYPAL_DEFAULT_URL = 'https://applypal.fly.dev';

async function queueToApplyPal(jobData) {
  if (!jobData?.linkedinUrl) return { skipped: true };
  const { applypalUrl, applypalApiKey } = await chrome.storage.local.get(['applypalUrl', 'applypalApiKey']);
  if (!applypalApiKey) return { skipped: true }; // not configured — local tracking only
  const base = (applypalUrl || APPLYPAL_DEFAULT_URL).replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/api/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${applypalApiKey}` },
      body: JSON.stringify({
        url: jobData.linkedinUrl,
        title: jobData.title || null,
        company: jobData.company || null,
        location: jobData.location || null,
        salary: jobData.salary || null,
        jd_text: jobData.description || null,
        source: 'manual',
      }),
    });
    const data = await res.json().catch(() => null);
    if (res.status === 409) {
      console.log('[ApplyPal] Already queued:', jobData.linkedinUrl);
      return { duplicate: true };
    }
    if (!res.ok) {
      console.warn('[ApplyPal] Queue failed:', res.status, data?.error);
      return { error: data?.error || `HTTP ${res.status}` };
    }
    console.log('[ApplyPal] ✅ Queued for review:', jobData.company, '-', jobData.title, `(queue id ${data?.id})`);
    return { queued: true, id: data?.id };
  } catch (e) {
    console.warn('[ApplyPal] Queue error:', e.message);
    return { error: e.message };
  }
}

chrome.action.onClicked.addListener((tab) => {
  // Only work on LinkedIn jobs pages
  if (tab.url && tab.url.includes('linkedin.com/jobs')) {
    // Send message to content script to toggle the floating panel
    chrome.tabs.sendMessage(tab.id, { action: 'togglePanel' });
  } else {
    // Show a notification if not on LinkedIn jobs page
    console.log('Please navigate to LinkedIn Jobs page first');
  }
});

// Handle messages from content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'trackJob') {
    // Save job to storage
    chrome.storage.local.get(['trackedJobs'], (result) => {
      const jobs = result.trackedJobs || [];

      // Check for duplicates based on LinkedIn URL or company + title
      const isDuplicate = jobs.some(existingJob => {
        // Primary check: LinkedIn URL (most reliable)
        if (message.jobData.linkedinUrl && existingJob.linkedinUrl) {
          // Extract job ID from LinkedIn URL for comparison
          const newJobId = message.jobData.linkedinUrl.match(/\/jobs\/view\/(\d+)/)?.[1];
          const existingJobId = existingJob.linkedinUrl.match(/\/jobs\/view\/(\d+)/)?.[1];

          if (newJobId && existingJobId && newJobId === existingJobId) {
            return true;
          }
        }

        // Fallback check: Company + Title (case-insensitive)
        const sameCompany = existingJob.company.toLowerCase().trim() ===
                           (message.jobData.company || '').toLowerCase().trim();
        const sameTitle = existingJob.title.toLowerCase().trim() ===
                         (message.jobData.title || '').toLowerCase().trim();

        return sameCompany && sameTitle;
      });

      if (isDuplicate) {
        console.log('[Background] ⚠️ Job already tracked:', message.jobData.company, '-', message.jobData.title);
        sendResponse({
          success: false,
          duplicate: true,
          message: 'This job is already tracked in your dashboard'
        });
        return;
      }

      // Create job entry
      const job = {
        id: 'job_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9),
        company: message.jobData.company || 'Unknown Company',
        title: message.jobData.title || 'Unknown Position',
        description: message.jobData.description || '',
        descriptionHtml: message.jobData.descriptionHtml || '',
        location: message.jobData.location || '',
        salary: message.jobData.salary || '',
        workType: message.jobData.workType || 'Not specified',
        linkedinUrl: message.jobData.linkedinUrl || '',
        dateApplied: new Date().toISOString(),
        status: 'applied',
        // Timing and competition data
        jobPostedHoursAgo: message.jobData.jobPostedHoursAgo || null,
        applicantsAtApplyTime: message.jobData.applicantsAtApplyTime || null,
        applicantsText: message.jobData.applicantsText || null,
        timeToApplyBucket: message.jobData.timeToApplyBucket || null,
        competitionBucket: message.jobData.competitionBucket || null,
        resumeFile: null,
        coverLetter: '',
        notes: '',
        timeline: [
          {
            date: new Date().toISOString(),
            event: 'Application tracked from LinkedIn',
            type: 'created'
          }
        ],
        tags: [],
        priority: 'medium',
        deadline: null,
        contactPerson: '',
        contactEmail: '',
        interviewDates: [],
        followUpDate: null,
        archived: false
      };

      jobs.unshift(job);

      // Also queue on the ApplyPal dashboard (fire-and-forget; local save never waits)
      queueToApplyPal(message.jobData);

      chrome.storage.local.set({ trackedJobs: jobs }, () => {
        console.log('[Background] ✅ Job tracked:', job.company, '-', job.title);
        sendResponse({ success: true, job: job });
      });
    });

    return true; // Keep message channel open for async response
  }

  if (message.action === 'openJobDetail') {
    // Open job detail page
    chrome.tabs.create({
      url: chrome.runtime.getURL(`tracking-dashboard/job-detail.html?id=${message.jobId}`)
    });
  }

  if (message.action === 'openDashboard') {
    // Open dashboard
    chrome.tabs.create({
      url: chrome.runtime.getURL('tracking-dashboard/dashboard.html')
    });
  }

  if (message.action === 'openProfileSetup') {
    // Open profile setup page (old wizard - kept for backward compatibility)
    chrome.tabs.create({
      url: chrome.runtime.getURL('autofill/profile-setup.html')
    });
  }

  if (message.action === 'openProfile') {
    // Open new profile page (view mode with inline editing)
    chrome.tabs.create({
      url: chrome.runtime.getURL('autofill/profile.html')
    });
  }
});


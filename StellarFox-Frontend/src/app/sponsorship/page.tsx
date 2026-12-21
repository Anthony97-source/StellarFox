import type { Metadata } from 'next';
import type { ReactElement } from 'react';

export const metadata: Metadata = {
  title: 'Sponsorship',
  description:
    'Support BANKERCHANGER through transparent sponsorship, community partnerships, and public funding reports.',
};

const tiers = [
  {
    name: 'Community',
    amount: '$25 / month',
    description: 'Help cover the everyday costs of keeping the project running.',
    benefits: ['Optional name listing on the sponsor page', 'Quarterly public funding updates'],
  },
  {
    name: 'Builder',
    amount: '$100 / month',
    description: 'Support ongoing product development and reliability work.',
    benefits: ['All Community recognition', 'Optional logo on the sponsor page'],
  },
  {
    name: 'Cornerstone',
    amount: '$500 / month',
    description: 'Make a substantial contribution to the long-term project roadmap.',
    benefits: ['All Builder recognition', 'Optional sponsor spotlight in a quarterly update'],
  },
  {
    name: 'Strategic partner',
    amount: 'Custom',
    description: 'Collaborate through funding, in-kind support, or community initiatives.',
    benefits: [
      'Recognition tailored by mutual agreement',
      'Potential co-hosted community initiatives',
    ],
  },
];

const allocations = [
  { category: 'Product engineering and security', share: '40%' },
  { category: 'Hosting, indexing, and infrastructure', share: '25%' },
  { category: 'Independent audits and reliability', share: '20%' },
  { category: 'Community and accessibility', share: '10%' },
  { category: 'Operations and reporting', share: '5%' },
];

const sponsorEmail = process.env.NEXT_PUBLIC_SPONSORSHIP_EMAIL;

export default function SponsorshipPage(): ReactElement {
  return (
    <main className="mx-auto max-w-5xl space-y-12 px-4 py-10">
      <header className="max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-wide text-amber-500">
          Community-funded, publicly accountable
        </p>
        <h1 className="mt-2 text-3xl font-black text-gray-900 dark:text-white">
          Support BANKERCHANGER
        </h1>
        <p className="mt-4 text-gray-600 dark:text-gray-300">
          Sponsorship helps fund the software, infrastructure, and independent reviews that keep the
          project dependable. The levels below are proposed monthly commitments, not payment options
          or a promise of investment returns.
        </p>
      </header>

      <section aria-labelledby="tiers-heading">
        <h2 id="tiers-heading" className="text-2xl font-bold text-gray-900 dark:text-white">
          Suggested sponsorship tiers
        </h2>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          Amounts are in USD. Recognition is optional and provided only with the sponsor&apos;s
          consent.
        </p>
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {tiers.map((tier) => (
            <article
              key={tier.name}
              className="rounded-xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-gray-900"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-lg font-bold text-gray-900 dark:text-white">{tier.name}</h3>
                <p className="font-semibold text-amber-600 dark:text-amber-400">{tier.amount}</p>
              </div>
              <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">{tier.description}</p>
              <ul className="mt-4 list-inside list-disc space-y-1 text-sm text-gray-600 dark:text-gray-300">
                {tier.benefits.map((benefit) => (
                  <li key={benefit}>{benefit}</li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>

      <section
        aria-labelledby="allocation-heading"
        className="rounded-xl border border-gray-200 bg-gray-50 p-6 dark:border-gray-800 dark:bg-gray-900"
      >
        <h2 id="allocation-heading" className="text-2xl font-bold text-gray-900 dark:text-white">
          Where the funding goes
        </h2>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
          These are proposed targets for unrestricted cash sponsorships. Quarterly reports will show
          actual spending by category and explain any material differences.
        </p>
        <dl className="mt-5 space-y-3">
          {allocations.map(({ category, share }) => (
            <div
              key={category}
              className="flex justify-between gap-4 border-b border-gray-200 pb-3 last:border-0 dark:border-gray-700"
            >
              <dt className="text-sm text-gray-700 dark:text-gray-200">{category}</dt>
              <dd className="shrink-0 text-sm font-semibold text-gray-900 dark:text-white">
                {share}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-sm font-medium text-gray-700 dark:text-gray-200">
          Sponsorship funds do not go into betting pools, user wagers, or personal market positions.
        </p>
      </section>

      <section className="grid gap-8 md:grid-cols-2">
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">
            Updates and accountability
          </h2>
          <p className="mt-2 text-sm leading-6 text-gray-600 dark:text-gray-300">
            We plan to publish a report each quarter, within 30 days of quarter-end. Reports will
            include funds received, spending by category, remaining balance, completed work, and
            explanations for material variances. Sponsor names and amounts will be disclosed only
            with permission; totals will still be reported.
          </p>
          <p className="mt-3 text-sm text-gray-600 dark:text-gray-300">
            No funding reports have been published on this page yet.
          </p>
        </div>
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">
            Partnerships and independence
          </h2>
          <p className="mt-2 text-sm leading-6 text-gray-600 dark:text-gray-300">
            We welcome support for security reviews, accessibility, infrastructure, and open
            community events. Sponsorship does not buy control over markets, odds, governance,
            product decisions, or access to user data. In-kind contributions will be disclosed
            separately from cash funding.
          </p>
        </div>
      </section>

      <section
        aria-labelledby="contact-heading"
        className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-6"
      >
        <h2 id="contact-heading" className="text-xl font-bold text-gray-900 dark:text-white">
          Interested in supporting the project?
        </h2>
        {sponsorEmail ? (
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            Contact us at{' '}
            <a className="font-semibold underline" href={`mailto:${sponsorEmail}`}>
              {sponsorEmail}
            </a>{' '}
            to discuss a sponsorship or partnership.
          </p>
        ) : (
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            Sponsorships are not yet accepting payments online. A verified contact and payment
            channel will be published here before funds are accepted. Do not send funds to addresses
            shared in unsolicited messages.
          </p>
        )}
      </section>
    </main>
  );
}

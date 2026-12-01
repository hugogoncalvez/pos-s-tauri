export const escapeHtml = (value) => {
    if (value == null) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
};

export const reportHeaderStyles = ({ accent = '#c2410c', logoMaxHeight = '110px', logoMaxWidth = '260px' } = {}) => `
    .report-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; }
    .report-brand { min-width: 0; }
    .report-logo { display: block; max-height: ${logoMaxHeight}; max-width: ${logoMaxWidth}; object-fit: contain; }
    .report-brand-name { font-size: 30px; font-weight: 800; letter-spacing: .5px; line-height: 1.1; text-transform: uppercase; color: #1f2933; }
    .report-brand-meta { margin-top: 6px; font-size: 10px; line-height: 1.6; color: #4b5563; }
    .report-doc { flex: 0 0 auto; text-align: right; }
    .report-doc-title { font-size: 17px; font-weight: 800; letter-spacing: .5px; text-transform: uppercase; color: ${accent}; }
    .report-doc-number { margin-top: 4px; font-size: 22px; font-weight: 800; color: #1f2933; }
    .report-doc-sub { margin-top: 4px; font-size: 10px; color: #6b7280; }
    .report-rule { margin-top: 12px; border-top: 2px solid #1f2933; }
    .report-meta { display: grid; gap: 12px; margin-top: 12px; margin-bottom: 16px; padding: 10px 14px; background: #f3f4f6; border-left: 5px solid ${accent}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .report-meta-item { min-width: 0; text-align: center; }
    .report-meta-label { display: block; font-size: 8.5px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #6b7280; }
    .report-meta-value { display: block; margin-top: 3px; font-size: 12px; font-weight: 700; color: #1f2933; overflow-wrap: anywhere; }
    .report-meta-sub { display: block; margin-top: 2px; font-size: 9px; color: #6b7280; }
    @media print {
        .report-head, .report-meta { break-inside: avoid; }
    }
`;

export const buildReportHeader = ({
    businessConfig,
    title,
    number = '',
    subtitle = '',
    meta = [],
    logoMaxHeight = '110px',
    logoMaxWidth = '260px'
}) => {
    const business = Array.isArray(businessConfig) ? businessConfig[0] : businessConfig;
    const name = business?.name || 'Sistema POS';
    const address = business?.address || '';
    const phone = business?.phone || '';
    const email = business?.email || '';
    const logo = business?.logo || '';

    const brandMetaLines = [];
    if (address) brandMetaLines.push(`<div>${escapeHtml(address)}</div>`);
    const contact = [phone ? `Tel. ${phone}` : '', email].filter(Boolean).join(' · ');
    if (contact) brandMetaLines.push(`<div>${escapeHtml(contact)}</div>`);

    const visibleMeta = meta.filter(item => item && item.value !== null && item.value !== undefined && item.value !== '');
    const metaColumns = Math.max(1, visibleMeta.length);

    return `
        <header class="report-head">
            <div class="report-brand">
                ${logo
                    ? `<img class="report-logo" src="${escapeHtml(logo)}" alt="${escapeHtml(name)}" style="max-height: ${logoMaxHeight}; max-width: ${logoMaxWidth};" />`
                    : `<div class="report-brand-name">${escapeHtml(name)}</div>`}
                ${brandMetaLines.length ? `<div class="report-brand-meta">${brandMetaLines.join('')}</div>` : ''}
            </div>
            <div class="report-doc">
                <div class="report-doc-title">${escapeHtml(title)}</div>
                ${number ? `<div class="report-doc-number">${escapeHtml(number)}</div>` : ''}
                ${subtitle ? `<div class="report-doc-sub">${escapeHtml(subtitle)}</div>` : ''}
            </div>
        </header>
        <div class="report-rule"></div>
        ${visibleMeta.length ? `
        <div class="report-meta" style="grid-template-columns: repeat(${metaColumns}, minmax(0, 1fr));">
            ${visibleMeta.map(item => `
                <div class="report-meta-item">
                    <span class="report-meta-label">${escapeHtml(item.label)}</span>
                    <span class="report-meta-value">${escapeHtml(item.value)}</span>
                    ${item.sub ? `<span class="report-meta-sub">${escapeHtml(item.sub)}</span>` : ''}
                </div>
            `).join('')}
        </div>` : ''}
    `;
};

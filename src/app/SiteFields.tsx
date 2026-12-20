import { useShallow } from 'zustand/react/shallow';
import { BUSINESS_LABELS, BUSINESS_TYPES, BusinessType } from './model';
import { useMapStore } from './store';
import { SelectField, TextField } from './Fields';

/**
 * What the site is and who it serves. Shared by the generate panel and map
 * settings; generation uses it to tailor topics and choose core pages.
 */
export default function SiteFields() {
  const site = useMapStore(
    useShallow(s => ({
      businessType: s.doc.businessType,
      sourceContext: s.doc.sourceContext,
      audience: s.doc.audience,
      location: s.doc.location,
      country: s.doc.locale.country,
      language: s.doc.locale.language,
    }))
  );
  const update = useMapStore(s => s.updateMeta);
  const locale = { country: site.country, language: site.language };

  return (
    <div className="space-y-4">
      <SelectField<BusinessType>
        label="Business type"
        value={site.businessType}
        options={BUSINESS_TYPES.map(t => [t, BUSINESS_LABELS[t]])}
        onChange={businessType => update({ businessType })}
      />
      <TextField
        label="About your site (source context)"
        multiline
        value={site.sourceContext}
        placeholder="An affiliate site reviewing home espresso machines for UK buyers"
        hint="What the site is and how it earns money. This decides which pages count as core."
        onCommit={sourceContext => update({ sourceContext: sourceContext.trim() })}
      />
      <TextField
        label="Audience"
        value={site.audience}
        placeholder="First-time buyers on a budget"
        onCommit={audience => update({ audience: audience.trim() })}
      />
      {site.businessType === 'local' && (
        <TextField
          label="Area served"
          value={site.location}
          placeholder="Leeds"
          hint="The town or region you work in."
          onCommit={location => update({ location: location.trim() })}
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Country"
          value={site.country}
          hint="Two letters, such as GB."
          onCommit={v => /^[a-z]{2}$/i.test(v.trim()) && update({ locale: { ...locale, country: v.trim().toUpperCase() } })}
        />
        <TextField
          label="Language"
          value={site.language}
          hint="Two letters, such as en."
          onCommit={v => /^[a-z]{2,3}$/i.test(v.trim()) && update({ locale: { ...locale, language: v.trim().toLowerCase() } })}
        />
      </div>
    </div>
  );
}

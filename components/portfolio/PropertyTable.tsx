import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { DataTable } from "@/components/ui/DataTable";
import type { PropertyView } from "@/modules/portfolio/service";

export function formatAddress(property: { addressLine1: string; addressLine2: string | null; city: string; region: string | null; postalCode: string | null }) {
  return [property.addressLine1, property.addressLine2, property.city, [property.region, property.postalCode].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
}

/** The address, without the street line when the property is already named after it. */
function addressBesidesName(property: PropertyView): string {
  if (property.name.trim().toLowerCase() !== property.addressLine1.trim().toLowerCase()) return formatAddress(property);
  return formatAddress({ ...property, addressLine1: "", addressLine2: property.addressLine2 });
}

/** One property table for every portal that lists properties. */
export function PropertyTable({ properties, basePath }: { properties: PropertyView[]; basePath: string }) {
  return (
    <DataTable
      caption="Properties"
      rows={properties}
      rowKey={(property) => property.id}
      columns={[
        {
          key: "name",
          header: "Property",
          render: (property) => (
            <>
              <Link href={`${basePath}/${property.id}`} className="dw-table__primary">
                {property.name}
              </Link>
              <span className="dw-table__secondary">{addressBesidesName(property)}</span>
            </>
          ),
        },
        { key: "reference", header: "Reference", render: (property) => <span className="dw-nowrap">{property.reference}</span> },
        { key: "type", header: "Type", render: (property) => property.propertyTypeLabel },
        { key: "units", header: "Units", align: "right", render: (property) => <span className="dw-number">{property.unitCount}</span> },
        {
          key: "status",
          header: "Status",
          render: (property) => <Badge tone={property.status === "active" ? "success" : "neutral"}>{property.status === "active" ? "Active" : "Inactive"}</Badge>,
        },
      ]}
    />
  );
}

import React from 'react';
import { Button } from './Controls';
import { BackIcon } from './Icons';

// The back button in a column's header on a narrow screen: it moves one
// column back (styles/narrow.css shows it only under 900px).
export const BackButton: React.FC<{ label: string; onClick: () => void }> = ({ label, onClick }) => (
  <Button kind="quiet" className="col-back" onClick={onClick} aria-label={`Back to ${label}`} title={`Back to ${label}`}>
    <BackIcon />
    <span>{label}</span>
  </Button>
);

/* Rubric wording for the judges' room view, transcribed from fll-challenge-bioglow-rubrics-color.pdf
   (2026 BIOGLOW season). Criteria are in the same order as OjsCalc.IP and OjsCalc.RD, two per group.
   Levels 1-3 carry the rubric's text; level 4 (Exceeds) needs a judge's comment instead.
   Replace this file each season with the new rubric's wording. */
'use strict';
window.OjsRubric = (() => {
  const LEVELS = ['Beginning', 'Developing', 'Accomplished', 'Exceeds'];
  const IP = {
    title: 'Innovation Project',
    intro: 'Fill out according to the Innovation Project presentation.',
    groups: [
      ['Identify', 'Team had a clearly defined problem that was well researched.'],
      ['Design', 'Team worked together while creating a project plan and developing their ideas.'],
      ['Create', 'Team developed an original idea or built on an existing one with a prototype model/drawing to represent their solution.'],
      ['Iterate', 'Team shared their ideas with others, collected feedback, and included improvements to their solution.'],
      ['Communicate', "Team shared an effective presentation of their solution, its impact on others, and celebrated their team's progress."],
    ],
    criteria: [
      ['Unclear definition of the problem', 'Partially clear definition of the problem', 'Clear definition of the problem'],
      ['Minimal evidence of research', 'Partial evidence of research from one or more sources', 'Clear, detailed research from a variety of sources'],
      ['Minimal evidence of an effective project plan', 'Partial evidence of an effective project plan', 'Clear evidence of an effective project plan'],
      ['Minimal evidence that development process involved all team members', 'Partial evidence that development process involved all team members', 'Clear evidence that development process involved all team members'],
      ['Minimal explanation of innovation in solution', 'Simple explanation of innovation in solution', 'Detailed explanation of innovation in solution'],
      ['Unclear model/drawing that represents the solution', 'Simple model/drawing that represents the solution', 'Detailed model/drawing that represents the solution'],
      ['Minimal sharing of their solution with others', 'Solution shared with at least one person/group', 'Solution shared with multiple people/groups'],
      ['Minimal evidence of improvements based on feedback', 'Partial evidence of improvements based on feedback', 'Clear evidence of improvements based on feedback'],
      ['Unclear explanation of the solution and its potential impact on others', 'Partially clear explanation of solution and its potential impact on others', 'Clear explanation of solution and its potential impact on others'],
      ['Presentation shows minimal pride or enthusiasm for their work', 'Presentation shows partial pride or enthusiasm for their work', 'Presentation clearly shows pride or enthusiasm for their work'],
    ],
  };
  const RD = {
    title: 'Robot Design',
    intro: 'Fill out according to the Robot Design explanation.',
    groups: [
      ['Identify', 'Team determined which missions to attempt, explored building and coding resources, and sought guidance as needed.'],
      ['Design', 'Team members worked collaboratively on their designs and developed the building and coding skills needed.'],
      ['Create', 'Team developed original designs or improved on existing ones according to their mission strategy.'],
      ['Iterate', 'Team repeatedly tested their robot and code to identify areas for improvement and incorporated the findings into their solutions.'],
      ['Communicate', 'Team effectively explained what they learned from the robot design process and celebrated their progress.'],
    ],
    criteria: [
      ['Minimal evidence of mission strategy', 'Partial evidence of mission strategy', 'Clear evidence of mission strategy'],
      ['Minimal use of building or coding resources', 'Some use of building or coding resources', 'Clear use of building or coding resources to support their mission strategy'],
      ['Minimal evidence that all team members contributed ideas', 'Partial evidence that all team members contributed ideas', 'Clear evidence that all team members contributed ideas'],
      ['Minimal evidence of building and coding skills in all team members', 'Partial evidence of building and coding skills in all team members', 'Clear evidence of building and coding skills in all team members'],
      ['Unclear explanation of attachments and their purpose', 'Simple explanation of attachments and their purpose', 'Clear explanation of innovative attachments and their purpose'],
      ['Unclear explanation of code and/or sensor use', 'Simple explanation of code and/or sensor use', 'Clear explanation of innovative code and/or sensor use'],
      ['Minimal evidence of testing their robot and code', 'Partial evidence of testing their robot and code', 'Clear evidence of repeated testing of their robot and code'],
      ['Minimal evidence of improvements based on testing', 'Partial evidence of improvements based on testing', 'Clear evidence of improvements based on testing'],
      ['Unclear explanation of process and lessons learned', 'Simple explanation of process and lessons learned', 'Detailed explanation of process and lessons learned'],
      ['Team shows minimal pride or enthusiasm for their work', 'Team shows partial pride or enthusiasm for their work', 'Team clearly shows pride or enthusiasm for their work'],
    ],
  };
  // The Judging Session Feedback page: "Great job..." and "Think about..." per area.
  const FEEDBACK = [
    ['CV', 'Core Values', 'How did the team demonstrate teamwork, discovery, inclusion, innovation, impact, and fun in their work?'],
    ['IP', 'Innovation Project', 'How did the team identify and approach solving a problem connected to the season theme?'],
    ['RD', 'Robot Design', 'How did the team approach solving robot game missions using building and coding?'],
  ];
  const CANDIDATES = [
    ['CANDB', 'Breakthrough Award', 'A team that made significant progress in their confidence and capability in at least one of the core areas of FIRST LEGO League.'],
    ['CANDR', 'Rising All-Star', 'A team that the judges notice and expect great things from in the future.'],
    ['CANDM', 'Motivate', 'A team that embraces the culture of FIRST LEGO League through team building, team spirit, and enthusiasm.'],
  ];
  return { LEVELS, IP, RD, FEEDBACK, CANDIDATES };
})();
